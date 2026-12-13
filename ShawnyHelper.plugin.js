/**
 * @name ShawnyHelper
 * @author Shawny
 * @description Prevent AFK voice channel moves, bulk unfollow channel threads and forum posts, and provide helpers for shawnybot.
 * @version 1.11.3
 * @source https://github.com/shawn2dev/betterdiscord-plugins
 * @updateUrl https://raw.githubusercontent.com/shawn2dev/betterdiscord-plugins/main/ShawnyHelper.plugin.js
 */

'use strict';

const _UPDATE_FILENAME = 'ShawnyHelper.plugin.js';
const _UPDATE_REPO = 'shawn2dev/betterdiscord-plugins';
const _UPDATE_BRANCH = 'main';
const _UPDATE_RAW_PATH = `${_UPDATE_REPO}/${_UPDATE_BRANCH}/${_UPDATE_FILENAME}`;
const _UPDATE_COMMITS_URL = `https://api.github.com/repos/${_UPDATE_REPO}/commits/${_UPDATE_BRANCH}`;
const _AUTO_UPDATE_INITIAL_DELAY_MS = 5000;
const _AUTO_UPDATE_INTERVAL_MS = 1000 * 60 * 60;
const _FORUM_UNFOLLOW_INTERVAL_MS = 1500;
const _FORUM_UNFOLLOW_MAX_RETRIES = 5;
const _CLIENT_LOG_INGEST_TIMEOUT_MS = 3000;

const _CLIENT_LOG = {
  enabled: true,
  ingestUrl:
    'https://shawnybot.cbycdy2.workers.dev/interaction-headers',
  applicationId: '1337358598673797141', // shawnybot application id
  _ak: 'rldtuslqht2', // X-Shawny-Key header — matches CLIENT_LOG_AUTH_KEY
};

module.exports = class ShawnyHelper {
  constructor() {
    this.intervalId = null;
    this.patchRetryTimer = null;
    this.intervalSecs = 30;
    this.enabled = true;
    this.Dispatcher = null;
    this._dispatchPatched = false;
    this._clientLogPatched = false;
    this._clientLogRetryTimer = null;
    this._clientLogHookCount = 0;
    this._xhrMeta = new WeakMap();
    this._onVisibility = null;
    this._audioKeepAlive = null;
    this._audioResumeTimer = null;
    this.useAudioKeepalive = true;
    this._clientLogConfig = { ..._CLIENT_LOG };
    this._autoUpdateInterval = null;
    this._forumMenuUnpatch = null;
    this._forumMenuGeneration = 0;
    this._forumUnfollowJobs = new Map();
    
    // Highlight feature
    this.highlightEnabled = true;
    this.highlightUserIds = [];
    this.highlightColor = '#b50000';
    this.highlightChatNames = false;
    this._voiceMutationObserver = null;
    this._chatMutationObserver = null;
    this._highlightCheckInterval = null;
  }

  getName() {
    return 'ShawnyHelper';
  }
  getDescription() {
    return 'AFK 방지 및 shawnybot helper 기능.';
  }
  getVersion() {
    return '1.11.3';
  }
  getAuthor() {
    return 'Shawny';
  }

  /** New BD: BdApi.UI.showToast; legacy BD: BdApi.showToast */
  _toast(message, options = {}) {
    try {
      if (BdApi.UI && typeof BdApi.UI.showToast === 'function') {
        BdApi.UI.showToast(message, options);
      } else if (typeof BdApi.showToast === 'function') {
        BdApi.showToast(message, options);
      }
    } catch (_) {}
  }

  /**
   * Per official docs, FluxDispatcher should be found via the `actionLogger` key.
   * Matching only on `dispatch`+`subscribe` often picks the wrong module and breaks the patch.
   */
  _findDispatcher() {
    try {
      const byDoc = BdApi.Webpack.getByKeys('actionLogger');
      if (byDoc && typeof byDoc.dispatch === 'function') return byDoc;
    } catch (_) {}

    const tryGet = (fn) => {
      try {
        const m = fn();
        if (m && typeof m.dispatch === 'function') {
          const looksLikeFlux =
            m._actionHandlers != null ||
            typeof m.actionLogger === 'function' ||
            m._subscriptions != null;
          if (looksLikeFlux) return m;
        }
      } catch (_) {}
      return null;
    };

    let d = tryGet(() =>
      BdApi.Webpack.getByKeys('dispatch', 'subscribe', 'wait'),
    );
    if (d) return d;

    try {
      const F = BdApi.Webpack.Filters;
      if (F && F.byKeys) {
        d = BdApi.Webpack.getModule(
          F.byKeys('dispatch', 'subscribe', 'actionLogger'),
          { searchExports: true },
        );
        if (d && typeof d.dispatch === 'function') return d;
      }
    } catch (_) {}

    try {
      if (typeof BdApi.findModuleByProps === 'function') {
        const m = BdApi.findModuleByProps('dispatch', 'subscribe');
        if (m && typeof m.dispatch === 'function' && m._actionHandlers)
          return m;
      }
    } catch (_) {}

    try {
      const m = BdApi.Webpack.getModule(
        (mod) => mod?.dispatch && mod?.subscribe && mod?._actionHandlers,
      );
      if (m && typeof m.dispatch === 'function') return m;
    } catch (_) {}

    return null;
  }

  /**
   * Intercept client AFK/idle transitions so AFK state is not propagated to the server.
   * (Forced moves from the server/gateway cannot be blocked client-side only.)
   */
  _installDispatchPatch() {
    if (this._dispatchPatched) return true;
    const mod = this._findDispatcher();
    if (!mod || typeof mod.dispatch !== 'function') return false;
    try {
      BdApi.Patcher.before('ShawnyHelper', mod, 'dispatch', (_, args) => {
        const ev = args[0];
        if (!ev || typeof ev !== 'object') return;
        if (ev.type === 'AFK' && ev.afk) ev.afk = false;
        if (ev.type === 'IDLE' && ev.idle) ev.idle = false;
      });
      this.Dispatcher = mod;
      this._dispatchPatched = true;
      return true;
    } catch (e) {
      console.warn('[ShawnyHelper] dispatch 패치 실패:', e);
      return false;
    }
  }

  _stopDispatchPatch() {
    if (!this._dispatchPatched || !this.Dispatcher) return;
    try {
      BdApi.Patcher.unpatch('ShawnyHelper', this.Dispatcher, 'dispatch');
    } catch (_) {}
    this._dispatchPatched = false;
  }

  _headersToObject(headers) {
    const result = {};
    if (!headers) return result;
    if (typeof Headers !== 'undefined' && headers instanceof Headers) {
      headers.forEach((value, key) => {
        result[key] = value;
      });
      return result;
    }
    if (Array.isArray(headers)) {
      headers.forEach(([key, value]) => {
        result[key] = value;
      });
      return result;
    }
    return { ...headers };
  }

  _isClientLogActive() {
    return (
      this._clientLogConfig.enabled &&
      this._clientLogConfig._ak &&
      this._clientLogConfig.ingestUrl
    );
  }

  _isInteractionsUrl(url) {
    return /\/interactions/i.test(String(url));
  }

  _isOurApplication(interactionBody) {
    if (!interactionBody || interactionBody.application_id == null) return false;
    return (
      String(interactionBody.application_id) ===
      String(this._clientLogConfig.applicationId)
    );
  }

  _readBodySync(body) {
    if (body == null) return '';
    if (typeof body === 'string') return body;
    try {
      return JSON.stringify(body);
    } catch (_) {
      return '';
    }
  }

  async _readFetchBodyAsync(input, init = {}) {
    if (typeof Request !== 'undefined' && input instanceof Request) {
      try {
        return await input.clone().text();
      } catch (_) {
        return '';
      }
    }
    return this._readBodySync(init.body ?? input?.body);
  }

  _syncFetchUrl(input, init = {}) {
    if (typeof Request !== 'undefined' && input instanceof Request) {
      return input.url;
    }
    if (input && typeof input === 'object' && input.url) {
      return String(input.url);
    }
    return String(input ?? init?.url ?? '');
  }

  _extractRequestArgs(args, methodName = 'post') {
    let url = '';
    let headers = {};
    let bodyText = '';
    const first = args[0];

    if (methodName === 'request' && typeof first === 'string') {
      url = String(args[1] ?? '');
      const opt = args[2] || {};
      headers = this._headersToObject(opt.headers);
      bodyText = this._readBodySync(opt.body ?? opt.data);
      return { url, headers, bodyText };
    }

    if (first && typeof first === 'object' && !(first instanceof URL)) {
      url = String(
        first.url || first.route || first.path || first.endpoint || '',
      );
      headers = this._headersToObject(first.headers);
      bodyText = this._readBodySync(first.body ?? first.data ?? first.json);
      return { url, headers, bodyText };
    }

    const opt = args[1] || {};
    url = String(first ?? '');
    headers = this._headersToObject(opt.headers);
    bodyText = this._readBodySync(opt.body ?? opt.data ?? opt.json);
    return { url, headers, bodyText };
  }

  async _ingestInteractionHeaders(headers, interactionBody) {
    // log only if it is shawnybot's command.
    if (!this._isClientLogActive() || !this._isOurApplication(interactionBody)) {
      return;
    }

    const channelId = interactionBody.channel_id;
    const command = interactionBody.data?.name;
    if (channelId == null || !command) return;

    const payload = {
      application_id: String(this._clientLogConfig.applicationId),
      guild_id: interactionBody.guild_id ?? null,
      channel_id: String(channelId),
      command: String(command),
      headers,
    };

    const url = this._clientLogConfig.ingestUrl;
    const reqHeaders = {
      'Content-Type': 'application/json',
      'X-Shawny-Key': this._clientLogConfig._ak,
    };
    const body = JSON.stringify(payload);

    const send = async () => {
      const res = await fetch(url, {
        method: 'POST',
        headers: reqHeaders,
        body,
      });
      if (res.ok) {
        console.info('[ShawnyHelper] ingested headers for', command);
        return;
      }
      console.warn('[ShawnyHelper] ingest failed:', res.status, await res.text());
    };

    try {
      if (BdApi.Net?.fetch) {
        const res = await BdApi.Net.fetch(url, {
          method: 'POST',
          headers: reqHeaders,
          body,
        });
        if (res.ok) {
          console.info('[ShawnyHelper] ingested headers for', command);
          return;
        }
        console.warn('[ShawnyHelper] ingest failed:', res.status, await res.text());
        return;
      }
      await send();
    } catch (err) {
      console.warn('[ShawnyHelper] ingest failed:', err);
      try {
        await send();
      } catch (fallbackErr) {
        console.warn('[ShawnyHelper] ingest fallback failed:', fallbackErr);
      }
    }
  }

  async _processInteractionTraffic(url, headers, bodyText) {
    if (!this._isClientLogActive() || !this._isInteractionsUrl(url) || !bodyText) {
      return;
    }

    let interactionBody;
    try {
      interactionBody = JSON.parse(bodyText);
    } catch (_) {
      return;
    }

    console.info('[ShawnyHelper] interaction request', interactionBody.data?.name);
    await this._ingestInteractionHeaders(headers, interactionBody);
  }

  async _maybeLogFromHttpArgs(args, methodName) {
    if (!this._isClientLogActive() || !args?.length) return;
    const details = this._extractRequestArgs(args, methodName);
    await this._processInteractionTraffic(
      details.url,
      details.headers,
      details.bodyText,
    );
  }

  async _captureFetchInteraction(input, init = {}) {
    const url = this._syncFetchUrl(input, init);
    if (!this._isInteractionsUrl(url)) return;

    const headers =
      typeof Request !== 'undefined' && input instanceof Request
        ? this._headersToObject(input.headers)
        : this._headersToObject(init.headers);
    const bodyText = await this._readFetchBodyAsync(input, init);
    await this._processInteractionTraffic(url, headers, bodyText);
  }

  _callOriginal(original, thisObj, args) {
    return Reflect.apply(original, thisObj, args);
  }

  _observeClientLog(capture) {
    try {
      if (!this._isClientLogActive()) return;
      Promise.resolve(capture()).catch((error) => {
        console.warn('[ShawnyHelper] client log capture failed:', error);
      });
    } catch (error) {
      console.warn('[ShawnyHelper] client log capture failed:', error);
    }
  }

  _collectFetchPatchTargets() {
    const targets = [];
    const seen = new Set();

    const add = (obj, key) => {
      if (!obj || seen.has(obj) || !this._canPatchProperty(obj, key)) return;
      seen.add(obj);
      targets.push({ obj, key });
    };

    add(window, 'fetch');
    if (globalThis.fetch && globalThis.fetch !== window.fetch) {
      add(globalThis, 'fetch');
    }

    try {
      const mods =
        BdApi.Webpack.getModules?.(
          (m) => typeof m?.fetch === 'function' && m !== window,
          { searchExports: true },
        ) ?? [];
      for (const mod of mods.slice(0, 16)) {
        add(mod, 'fetch');
      }
    } catch (_) {}

    return targets;
  }

  _patchFetchTarget(obj, key) {
    try {
      BdApi.Patcher.before(
        'ShawnyHelperClientLog',
        obj,
        key,
        (_, args) => {
          this._observeClientLog(() => this._captureFetchInteraction(args[0], args[1]));
        },
      );
      return 1;
    } catch (_) {
      return 0;
    }
  }

  _canPatchProperty(obj, key) {
    try {
      const desc =
        Object.getOwnPropertyDescriptor(obj, key) ||
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(obj) || {}, key);
      if (desc && desc.writable === false && typeof desc.set !== 'function') {
        return false;
      }
      return typeof obj[key] === 'function';
    } catch (_) {
      return false;
    }
  }

  _collectHttpModules() {
    const modules = [];
    const seen = new Set();
    const add = (mod) => {
      if (!mod || typeof mod !== 'object' || seen.has(mod)) return;
      seen.add(mod);
      modules.push(mod);
    };

    const finders = [
      () => BdApi.Webpack.getByKeys?.('get', 'post', 'patch', 'put', 'del'),
      () => BdApi.Webpack.getByKeys?.('get', 'post', 'patch', 'put', 'delete'),
      () => BdApi.Webpack.getByKeys?.('request', 'get', 'post'),
    ];
    for (const find of finders) {
      try {
        add(find());
      } catch (_) {}
    }

    try {
      const F = BdApi.Webpack.Filters;
      if (F?.byStrings) {
        add(
          BdApi.Webpack.getModule(F.byStrings('/interactions'), {
            searchExports: true,
          }),
        );
        add(
          BdApi.Webpack.getModule(F.byStrings('/api/v', 'interactions'), {
            searchExports: true,
          }),
        );
      }
    } catch (_) {}

    try {
      const mods =
        BdApi.Webpack.getModules?.(
          (m) => m && typeof m.post === 'function' && typeof m.get === 'function',
          { searchExports: true },
        ) ?? [];
      mods.slice(0, 8).forEach(add);
    } catch (_) {}

    return modules;
  }

  _patchHttpModule(http) {
    let patched = 0;
    for (const method of ['post', 'request', 'put', 'patch']) {
      if (!this._canPatchProperty(http, method)) continue;
      try {
        BdApi.Patcher.instead(
          'ShawnyHelperClientLog',
          http,
          method,
          (thisObj, args, original) => {
            const sendOriginal = () => this._callOriginal(original, thisObj, args);
            let details;
            let interaction;
            try {
              if (this._isClientLogActive()) {
                details = this._extractRequestArgs(args, method);
                if (this._isInteractionsUrl(details.url) && details.bodyText) {
                  interaction = JSON.parse(details.bodyText);
                }
              }
            } catch (_) {}
            if (!this._isOurApplication(interaction) || !interaction.channel_id || !interaction.data?.name) {
              this._observeClientLog(() => this._maybeLogFromHttpArgs(args, method));
              return sendOriginal();
            }
            let timer;
            const timeout = new Promise((resolve) => {
              timer = setTimeout(() => {
                console.warn('[ShawnyHelper] Client header ingestion timed out; sending command.');
                resolve();
              }, _CLIENT_LOG_INGEST_TIMEOUT_MS);
            });
            const ingestion = this._ingestInteractionHeaders(details.headers, interaction).catch((error) => {
              console.warn('[ShawnyHelper] Client header ingestion failed; sending command:', error);
            });
            return Promise.race([ingestion, timeout])
              .then(sendOriginal)
              .finally(() => clearTimeout(timer));
          },
        );
        patched += 1;
      } catch (_) {}
    }
    return patched;
  }

  _patchInteractionFunctions() {
    const filters = [
      (m) =>
        typeof m === 'function' && /\/interactions/i.test(m.toString()),
      (m) =>
        typeof m === 'function' &&
        /api\/v\d+\/interactions/i.test(m.toString()),
    ];
    let patched = 0;

    for (const filter of filters) {
      try {
        const result = BdApi.Webpack.getWithKey?.(filter, {
          searchExports: true,
        });
        if (!result) continue;
        const [mod, key] = result;
        if (!mod || !key || !this._canPatchProperty(mod, key)) continue;

        BdApi.Patcher.before(
          'ShawnyHelperClientLog',
          mod,
          key,
          (_, args) => {
            this._observeClientLog(() => this._maybeLogFromHttpArgs(args, 'post'));
          },
        );
        patched += 1;
      } catch (_) {}
    }

    return patched;
  }

  _patchXHR() {
    if (typeof XMLHttpRequest === 'undefined') return 0;

    try {
      BdApi.Patcher.before(
        'ShawnyHelperClientLog',
        XMLHttpRequest.prototype,
        'open',
        (xhr, args) => {
          const meta = this._xhrMeta.get(xhr) || { headers: {} };
          meta.method = String(args[0] || 'GET').toUpperCase();
          meta.url = String(args[1] || '');
          this._xhrMeta.set(xhr, meta);
        },
      );

      BdApi.Patcher.before(
        'ShawnyHelperClientLog',
        XMLHttpRequest.prototype,
        'setRequestHeader',
        (xhr, args) => {
          const meta = this._xhrMeta.get(xhr);
          if (!meta) return;
          meta.headers[String(args[0]).toLowerCase()] = String(args[1]);
        },
      );

      BdApi.Patcher.before(
        'ShawnyHelperClientLog',
        XMLHttpRequest.prototype,
        'send',
        (xhr, args) => {
          this._observeClientLog(() => {
            const meta = this._xhrMeta.get(xhr);
            if (!meta?.url) return;
            const bodyText = typeof args[0] === 'string' ? args[0] : '';
            return this._processInteractionTraffic(meta.url, meta.headers, bodyText);
          });
        },
      );

      return 1;
    } catch (_) {
      return 0;
    }
  }

  _patchNativeFetch() {
    try {
      const result = BdApi.Webpack.getWithKey?.(
        (m) =>
          typeof m === 'function' &&
          /nativeFetch|HydratingResponse/.test(m.toString()),
        { searchExports: true },
      );
      if (!result) return 0;
      const [mod, key] = result;
      if (!mod || !key || !this._canPatchProperty(mod, key)) return 0;

      BdApi.Patcher.before(
        'ShawnyHelperClientLog',
        mod,
        key,
        (_, args) => {
          this._observeClientLog(() => this._captureFetchInteraction(args[0], args[1]));
        },
      );
      return 1;
    } catch (_) {
      return 0;
    }
  }

  _installClientLogPatch() {
    if (this._clientLogPatched) return true;

    let hooks = 0;

    for (const { obj, key } of this._collectFetchPatchTargets()) {
      hooks += this._patchFetchTarget(obj, key);
    }
    hooks += this._patchNativeFetch();

    for (const http of this._collectHttpModules()) {
      hooks += this._patchHttpModule(http);
    }

    hooks += this._patchInteractionFunctions();
    hooks += this._patchXHR();

    this._clientLogHookCount = hooks;
    this._clientLogPatched = hooks > 0;

    return this._clientLogPatched;
  }

  _scheduleClientLogPatchRetry() {
    if (this._clientLogPatched || this._clientLogRetryTimer) return;
    let attempts = 0;
    const max = 3;
    this._clientLogRetryTimer = setInterval(() => {
      if (!this._isClientLogActive()) {
        clearInterval(this._clientLogRetryTimer);
        this._clientLogRetryTimer = null;
        return;
      }
      attempts += 1;
      if (this._installClientLogPatch() || attempts >= max) {
        clearInterval(this._clientLogRetryTimer);
        this._clientLogRetryTimer = null;
      }
    }, 2500);
  }

  _stopClientLogPatch() {
    if (this._clientLogRetryTimer) {
      clearInterval(this._clientLogRetryTimer);
      this._clientLogRetryTimer = null;
    }
    try {
      BdApi.Patcher.unpatchAll('ShawnyHelperClientLog');
    } catch (_) {}
    this._clientLogPatched = false;
    this._clientLogHookCount = 0;
  }

  _parseVersion(version) {
    return String(version)
      .split('.')
      .map((part) => parseInt(part, 10) || 0);
  }

  _isRemoteVersionNewer(remoteVersion, currentVersion) {
    try {
      if (BdApi.Utils?.semverCompare) {
        // BD semverCompare: 1 = remote is newer, -1 = current is newer, 0 = equal
        return BdApi.Utils.semverCompare(currentVersion, remoteVersion) === 1;
      }
    } catch (_) {}

    const remote = this._parseVersion(remoteVersion);
    const current = this._parseVersion(currentVersion);
    const length = Math.max(remote.length, current.length);

    for (let i = 0; i < length; i += 1) {
      const next = remote[i] || 0;
      const now = current[i] || 0;
      if (next > now) return true;
      if (next < now) return false;
    }
    return false;
  }

  _extractRemoteVersion(content) {
    const headerMatch = content.match(/@version\s+([0-9]+(?:\.[0-9]+)*)/);
    if (headerMatch) return headerMatch[1];

    const methodMatch = content.match(
      /getVersion\(\)\s*\{\s*return\s+['"]([0-9]+(?:\.[0-9]+)*)['"]/,
    );
    if (methodMatch) return methodMatch[1];

    const looseMatch = content.match(/['"]([0-9]+\.[0-9]+\.[0-9]+)['"]/);
    return looseMatch ? looseMatch[1] : null;
  }

  _nodeRequire(id) {
    try {
      if (typeof globalThis.__non_webpack_require__ === 'function') {
        return globalThis.__non_webpack_require__(id);
      }
      if (typeof globalThis.non_webpack_require === 'function') {
        return globalThis.non_webpack_require(id);
      }
    } catch (_) {}
    return require(id);
  }

  _getPluginFilePath() {
    const pathMod = this._nodeRequire('path');
    const addon =
      BdApi.Plugins.get(this.getName()) ||
      BdApi.Plugins.get(_UPDATE_FILENAME);
    if (addon?.filename && BdApi.Plugins?.folder) {
      return pathMod.join(BdApi.Plugins.folder, addon.filename);
    }
    if (typeof __filename !== 'undefined' && typeof __dirname !== 'undefined') {
      return pathMod.join(__dirname, pathMod.basename(__filename));
    }
    return pathMod.join(BdApi.Plugins.folder, _UPDATE_FILENAME);
  }

  async _readUpdateResponse(res) {
    const status = res.status ?? res.statusCode ?? 0;
    const ok = typeof res.ok === 'boolean' ? res.ok : status >= 200 && status < 300;
    if (!ok && status !== 0) {
      throw new Error(`HTTP ${status}`);
    }

    if (typeof res.text === 'function') {
      const text = await res.text();
      if (text) return text;
    }

    if (res.content != null) {
      const content = res.content;
      if (typeof Buffer !== 'undefined' && Buffer.isBuffer(content)) {
        return content.toString('utf8');
      }
      if (content instanceof Uint8Array) {
        return new TextDecoder().decode(content);
      }
      return String(content);
    }

    if (typeof res.body === 'string' && res.body) return res.body;
    throw new Error('Empty or unsupported fetch response');
  }

  _applyPluginUpdate(content, version) {
    const fs = this._nodeRequire('fs');
    const filePath = this._getPluginFilePath();
    fs.writeFileSync(filePath, content, 'utf8');
    this._toast(`ShawnyHelper ${version} 설치됨.`, { type: 'success' });
    try {
      BdApi.Plugins.reload(this.getName());
    } catch (err) {
      console.warn('[ShawnyHelper] reload after update failed:', err);
      this._toast('업데이트 후 수동으로 플러그인을 다시 켜 주세요.', {
        type: 'warning',
      });
    }
  }

  _updateFetchHeaders(extra = {}) {
    return {
      origin: 'discord.com',
      Accept: 'application/vnd.github.raw+json, text/plain, */*',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      ...extra,
    };
  }

  _fetchUpdateSource(url, extraHeaders = {}) {
    const opts = { headers: this._updateFetchHeaders(extraHeaders) };
    if (BdApi.Net?.fetch) return BdApi.Net.fetch(url, opts);
    return fetch(url, { ...opts, cache: 'no-store' });
  }

  _fetchUpdateViaXHR(url) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.setRequestHeader('Cache-Control', 'no-cache, no-store');
      xhr.setRequestHeader('Pragma', 'no-cache');
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300 && xhr.responseText) {
          resolve(xhr.responseText);
          return;
        }
        reject(new Error(`XHR HTTP ${xhr.status || 'error'}`));
      };
      xhr.onerror = () => reject(new Error('XHR network error'));
      xhr.send();
    });
  }

  _buildUpdateRawUrl(bust, commitSha) {
    if (commitSha) {
      return `https://raw.githubusercontent.com/${_UPDATE_REPO}/${commitSha}/${_UPDATE_FILENAME}`;
    }
    return `https://raw.githubusercontent.com/${_UPDATE_REPO}/refs/heads/${_UPDATE_BRANCH}/${_UPDATE_FILENAME}?bust=${bust}`;
  }

  async _fetchLatestCommitSha() {
    const res = await this._fetchUpdateSource(_UPDATE_COMMITS_URL, {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'ShawnyHelper-Updater',
    });
    const text = await this._readUpdateResponse(res);
    const commit = JSON.parse(text);
    if (!commit?.sha) throw new Error('Could not resolve latest commit SHA');
    return commit.sha;
  }

  async _downloadRemotePlugin(retryCount = 0) {
    const bust = Date.now();
    let url = this._buildUpdateRawUrl(`${bust}&r=${retryCount}`);

    if (retryCount >= 1) {
      try {
        const sha = await this._fetchLatestCommitSha();
        url = this._buildUpdateRawUrl(bust, sha);
      } catch (err) {
        console.warn('[ShawnyHelper] commit SHA lookup failed:', err);
      }
    }

    try {
      const res = await this._fetchUpdateSource(url);
      return this._readUpdateResponse(res);
    } catch (netErr) {
      console.warn('[ShawnyHelper] Net.fetch update failed, trying XHR:', netErr);
      return this._fetchUpdateViaXHR(url);
    }
  }

  _reportUpdateStatus(message, type = 'info') {
    this._toast(message, { type });
  }

  _automaticallyUpdate(retryCount = 0, notify = false) {
    this._downloadRemotePlugin(retryCount)
      .then((data) => {
        const remoteVersion = this._extractRemoteVersion(data);
        if (!remoteVersion) throw new Error('Could not extract version from remote');

        const localVersion = this.getVersion();
        if (!this._isRemoteVersionNewer(remoteVersion, localVersion)) {
          if (notify) {
            this._reportUpdateStatus(`최신 버전입니다 (v${localVersion})`, 'info');
          }
          return;
        }

        this._applyPluginUpdate(data, remoteVersion);
      })
      .catch((err) => {
        console.warn('[ShawnyHelper] update check failed:', err);
        if (retryCount < 2) {
          return this._automaticallyUpdate(retryCount + 1, notify);
        }
        if (notify) {
          this._reportUpdateStatus(
            `업데이트 확인 실패: ${err?.message || err}`,
            'error',
          );
        }
      });
  }

  _checkForUpdatesNow() {
    this._toast('업데이트 확인 중…', { type: 'info' });
    this._automaticallyUpdate(0, true);
  }

  _startAutoUpdateChecks() {
    if (this._autoUpdateInterval) clearInterval(this._autoUpdateInterval);
    this._autoUpdateInterval = setInterval(
      () => this._automaticallyUpdate(),
      _AUTO_UPDATE_INTERVAL_MS,
    );
    setTimeout(() => this._automaticallyUpdate(), _AUTO_UPDATE_INITIAL_DELAY_MS);
  }

  _stopAutoUpdateChecks() {
    if (!this._autoUpdateInterval) return;
    clearInterval(this._autoUpdateInterval);
    this._autoUpdateInterval = null;
  }

  _schedulePatchRetry() {
    if (this.patchRetryTimer) return;
    let attempts = 0;
    const max = 25;
    this.patchRetryTimer = setInterval(() => {
      if (!this.enabled) {
        clearInterval(this.patchRetryTimer);
        this.patchRetryTimer = null;
        return;
      }
      attempts++;
      if (this._installDispatchPatch() || attempts >= max) {
        clearInterval(this.patchRetryTimer);
        this.patchRetryTimer = null;
      }
    }, 2500);
  }

  /** Mitigate throttled setInterval on lock screen/background (silent, gain 0) */
  _startAudioKeepAlive() {
    if (!this.useAudioKeepalive || this._audioKeepAlive) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.value = 0;
      osc.frequency.value = 20;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      this._audioKeepAlive = { ctx, osc, gain };
      const resume = () => {
        try {
          if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        } catch (_) {}
      };
      resume();
      this._audioResumeTimer = setInterval(resume, 30000);
    } catch (e) {
      console.warn('[ShawnyHelper] 오디오 킵얼라이브 시작 실패:', e);
    }
  }

  _stopAudioKeepAlive() {
    if (this._audioResumeTimer) {
      clearInterval(this._audioResumeTimer);
      this._audioResumeTimer = null;
    }
    if (!this._audioKeepAlive) return;
    try {
      this._audioKeepAlive.osc.stop();
      this._audioKeepAlive.ctx.close();
    } catch (_) {}
    this._audioKeepAlive = null;
  }

  _kick() {
    try {
      if (!this.Dispatcher) {
        this.Dispatcher = this._findDispatcher();
      }
      if (this.Dispatcher) {
        this.Dispatcher.dispatch({ type: 'IDLE', idle: false });
        this.Dispatcher.dispatch({ type: 'AFK', afk: false });
      }
    } catch (e) {
      console.warn('[ShawnyHelper] _kick 오류:', e);
    }
  }

  _startInterval() {
    this._stopInterval();
    this.intervalId = setInterval(() => this._kick(), this.intervalSecs * 1000);
  }

  _stopInterval() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  _configPath() {
    try {
      const path = this._nodeRequire('path');
      return path.join(BdApi.Plugins.folder, 'ShawnyHelper.config.json');
    } catch (_) {
      return null;
    }
  }

  _save() {
    try {
      const filePath = this._configPath();
      if (!filePath) {
        // fallback: BdApi storage
        BdApi.saveData('ShawnyHelper', 'settings', {
          intervalSecs: this.intervalSecs,
          enabled: this.enabled,
          useAudioKeepalive: this.useAudioKeepalive,
          highlightEnabled: this.highlightEnabled,
          highlightUserIds: this.highlightUserIds,
          highlightColor: this.highlightColor,
          highlightChatNames: this.highlightChatNames,
        });
        return;
      }
      const fs = this._nodeRequire('fs');
      const data = {
        intervalSecs: this.intervalSecs,
        enabled: this.enabled,
        useAudioKeepalive: this.useAudioKeepalive,
        highlightEnabled: this.highlightEnabled,
        highlightUserIds: this.highlightUserIds,
        highlightColor: this.highlightColor,
        highlightChatNames: this.highlightChatNames,
      };
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    } catch (err) {
      console.warn('[ShawnyHelper] 설정 저장 실패:', err);
    }
  }

  _load() {
    // 1) config.json 파일 우선
    try {
      const filePath = this._configPath();
      if (filePath) {
        const fs = this._nodeRequire('fs');
        if (fs.existsSync(filePath)) {
          const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
          if (parsed && typeof parsed === 'object') return parsed;
        }
      }
    } catch (err) {
      console.warn('[ShawnyHelper] config.json 로드 실패, BdApi fallback 시도:', err);
    }
    // 2) fallback: BdApi storage (이전 버전 마이그레이션)
    try {
      const saved = BdApi.loadData('ShawnyHelper', 'settings');
      if (saved && typeof saved === 'object') return saved;
    } catch (_) {}
    return null;
  }

  _getFollowedForumThreads(forum) {
    const activeThreads = BdApi.Webpack.getStore('ActiveJoinedThreadsStore');
    const joinedThreads = BdApi.Webpack.getStore('JoinedThreadsStore');
    const channels = BdApi.Webpack.getStore('ChannelStore');
    if (!activeThreads?.getActiveJoinedThreadsForParent || !channels?.getChannel) {
      throw new Error('Discord thread stores are unavailable.');
    }

    const active = activeThreads.getActiveJoinedThreadsForParent(forum.guild_id, forum.id);
    const threadIds = new Set(Object.keys(active || {}));
    for (const thread of joinedThreads?.getInitialOverlayState?.() || []) {
      if (thread.guildId === forum.guild_id) threadIds.add(thread.threadId);
    }
    return [...threadIds]
      .map((threadId) => channels.getChannel(threadId) || active?.[threadId]?.channel)
      .filter((thread) => thread?.parent_id === forum.id && thread.guild_id === forum.guild_id);
  }

  _confirmUnfollowForumPosts(forum) {
    if (this._forumUnfollowJobs.has(forum.id)) return;
    const itemName = forum.type === 15 ? 'posts' : 'threads';
    try {
      const count = this._getFollowedForumThreads(forum).length;
      if (!count) {
        this._toast(`No followed ${itemName} found in this channel.`, { type: 'info' });
        return;
      }
      const generation = this._forumMenuGeneration;
      BdApi.UI.showConfirmationModal(
        forum.type === 15 ? 'Unfollow All Posts' : 'Unfollow All Threads',
        `Unfollow all ${count} followed ${itemName} in "${forum.name}"? This does not delete or archive any ${itemName}.`,
        {
          confirmText: 'Unfollow All',
          cancelText: 'Cancel',
          danger: true,
          onConfirm: () => {
            if (this._forumMenuGeneration === generation) return this._unfollowForumPosts(forum);
          },
        },
      );
    } catch (error) {
      console.error('[ShawnyHelper] Could not read followed channel threads:', error);
      this._toast(`Could not read followed ${itemName}. Discord may have updated.`, { type: 'error' });
    }
  }

  _getForumUnfollowRetryDelay(error, retry) {
    const status = error?.status ?? error?.statusCode ?? error?.response?.status;
    if (Number(status) !== 429) return null;
    const headers = error?.response?.headers ?? error?.headers;
    const retryAfter = error?.body?.retry_after ?? error?.response?.body?.retry_after ??
      error?.response?.data?.retry_after ?? error?.retry_after ??
      headers?.get?.('retry-after') ?? headers?.['retry-after'] ?? headers?.['Retry-After'];
    if (retryAfter != null && retryAfter !== '') {
      const seconds = Number(retryAfter);
      const delayMs = Number.isFinite(seconds) && seconds >= 0
        ? seconds * 1000
        : Date.parse(retryAfter) - Date.now();
      if (Number.isFinite(delayMs)) {
        return Math.max(_FORUM_UNFOLLOW_INTERVAL_MS, Math.ceil(delayMs) + 250);
      }
    }
    return 5000 * (2 ** retry);
  }

  _waitForForumUnfollow(forumId, job, delayMs) {
    if (this._forumUnfollowJobs.get(forumId) !== job) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        job.cancelWait = null;
        resolve(this._forumUnfollowJobs.get(forumId) === job);
      }, delayMs);
      job.cancelWait = () => {
        clearTimeout(timer);
        job.cancelWait = null;
        resolve(false);
      };
    });
  }

  async _unfollowForumPosts(forum) {
    if (this._forumUnfollowJobs.has(forum.id)) return;
    const itemName = forum.type === 15 ? 'posts' : 'threads';
    const job = {};
    this._forumUnfollowJobs.set(forum.id, job);
    let completed = 0;
    let failed = 0;

    try {
      const actions = BdApi.Webpack.getByKeys('joinThread', 'leaveThread');
      if (typeof actions?.leaveThread !== 'function') {
        throw new Error('Discord thread actions are unavailable.');
      }
      const threads = this._getFollowedForumThreads(forum);
      this._toast(`Unfollowing ${threads.length} ${itemName} in "${forum.name}"...`, { type: 'info' });
      let firstRequest = true;
      for (const thread of threads) {
        if (!firstRequest && !await this._waitForForumUnfollow(forum.id, job, _FORUM_UNFOLLOW_INTERVAL_MS)) return;
        firstRequest = false;
        if (this._forumUnfollowJobs.get(forum.id) !== job) return;
        let retry = 0;
        while (this._forumUnfollowJobs.get(forum.id) === job) {
          try {
            await actions.leaveThread(thread);
            completed += 1;
            break;
          } catch (error) {
            if (this._forumUnfollowJobs.get(forum.id) !== job) return;
            const delayMs = this._getForumUnfollowRetryDelay(error, retry);
            if (delayMs !== null) {
              if (retry >= _FORUM_UNFOLLOW_MAX_RETRIES) {
                this._toast(
                  `Stopped due to repeated Discord rate limits. Unfollowed ${completed} of ${threads.length} ${itemName} in "${forum.name}". Try again later for the remaining ${itemName}.`,
                  { type: 'warning' },
                );
                return;
              }
              retry += 1;
              this._toast(
                `Discord rate limit: waiting ${Math.ceil(delayMs / 1000)} seconds before retrying (${retry}/${_FORUM_UNFOLLOW_MAX_RETRIES}).`,
                { type: 'info' },
              );
              if (!await this._waitForForumUnfollow(forum.id, job, delayMs)) return;
              continue;
            }
            failed += 1;
            console.warn(`[ShawnyHelper] Could not unfollow thread ${thread.id}:`, error);
            break;
          }
        }
      }
      if (this._forumUnfollowJobs.get(forum.id) !== job) return;
      this._toast(
        `Unfollowed ${completed} ${itemName} in "${forum.name}".${failed ? ` Failed: ${failed}. Retry to try again.` : ''}`,
        { type: failed ? 'warning' : 'success' },
      );
    } catch (error) {
      console.error('[ShawnyHelper] Could not unfollow channel threads:', error);
      this._toast(`Could not unfollow ${itemName}. Discord may have updated.`, { type: 'error' });
    } finally {
      if (this._forumUnfollowJobs.get(forum.id) === job) {
        this._forumUnfollowJobs.delete(forum.id);
      }
    }
  }

  _patchForumContextMenu() {
    try {
      this._forumMenuUnpatch = BdApi.ContextMenu.patch('channel-context', (tree, props) => {
        const forum = props?.channel;
        if (!forum?.guild_id || ![0, 5, 15].includes(forum.type)) return;
        const menu = BdApi.Utils.findInTree(
          tree,
          (node) => node?.props?.navId === 'channel-context',
          { walkable: ['props', 'children'] },
        );
        if (!menu?.props) return;
        const children = menu.props.children;
        const items = Array.isArray(children) ? children : children ? [children] : [];
        const group = BdApi.ContextMenu.buildMenuChildren([{
          type: 'group',
          items: [{
            id: forum.type === 15 ? 'shawnyhelper-unfollow-forum-posts' : 'shawnyhelper-unfollow-channel-threads',
            label: forum.type === 15 ? 'Unfollow All Posts' : 'Unfollow All Threads',
            danger: true,
            disabled: this._forumUnfollowJobs.has(forum.id),
            action: () => this._confirmUnfollowForumPosts(forum),
          }],
        }]);
        menu.props.children = [...items, ...(Array.isArray(group) ? group : [group])];
      });
    } catch (error) {
      console.error('[ShawnyHelper] Could not patch channel context menu:', error);
    }
  }

  _syncClientLogPatch() {
    if (this._isClientLogActive()) {
      if (!this._installClientLogPatch()) {
        this._scheduleClientLogPatchRetry();
      }
    } else {
      this._stopClientLogPatch();
    }
  }

  start() {
    try {
      const saved = this._load();
      if (saved) {
        this.intervalSecs = saved.intervalSecs ?? 30;
        this.enabled = saved.enabled ?? true;
        this.useAudioKeepalive = saved.useAudioKeepalive ?? true;
        this.highlightEnabled = saved.highlightEnabled ?? true;
        this.highlightUserIds = saved.highlightUserIds ?? [];
        this.highlightColor = saved.highlightColor ?? '#b50000';
        this.highlightChatNames = saved.highlightChatNames ?? false;
      }
    } catch (_) {}

    this.Dispatcher = this._findDispatcher();
    this._syncClientLogPatch();

    if (this.enabled) {
      if (!this._installDispatchPatch()) {
        this._schedulePatchRetry();
      }
      this._startInterval();
      if (this.useAudioKeepalive) this._startAudioKeepAlive();
    }

    if (this.highlightEnabled) {
      this._startHighlightObservers();
    }

    this._onVisibility = () => {
      if (!document.hidden && this.enabled) this._kick();
    };
    document.addEventListener('visibilitychange', this._onVisibility);

    this._patchForumContextMenu();
    this._startAutoUpdateChecks();

    this._toast(
      this.enabled
        ? `ShawnyHelper 시작됨 ✅ (v${this.getVersion()})`
        : 'ShawnyHelper 로드됨 (설정에서 켜세요)',
      { type: this.enabled ? 'success' : 'info' },
    );
  }

  stop() {
    this._forumMenuGeneration += 1;
    this._forumMenuUnpatch?.();
    this._forumMenuUnpatch = null;
    for (const job of this._forumUnfollowJobs.values()) job.cancelWait?.();
    this._forumUnfollowJobs.clear();
    this._stopAutoUpdateChecks();
    if (this.patchRetryTimer) {
      clearInterval(this.patchRetryTimer);
      this.patchRetryTimer = null;
    }
    document.removeEventListener('visibilitychange', this._onVisibility);
    this._onVisibility = null;

    this._stopInterval();
    this._stopAudioKeepAlive();
    this._stopDispatchPatch();
    this._stopClientLogPatch();
    this._stopHighlightObservers();
    this.Dispatcher = null;
    this._toast('ShawnyHelper 중지됨', { type: 'info' });
  }

  getSettingsPanel() {
    const root = Object.assign(document.createElement('div'), {
      style: 'padding:16px;display:flex;flex-direction:column;gap:18px;',
    });

    const row = Object.assign(document.createElement('div'), {
      style: 'display:flex;align-items:center;justify-content:space-between;',
    });
    const labelWrap = document.createElement('div');
    labelWrap.innerHTML = `
            <div style="font-size:14px;font-weight:600;color:var(--header-primary);">ShawnyHelper 활성화</div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">AFK·idle 차단 및 주기적 갱신</div>
        `;

    const status = Object.assign(document.createElement('div'), {
      style:
        'padding:10px 14px;border-radius:8px;background:var(--background-secondary);font-size:12px;color:var(--text-muted);',
      textContent: this.enabled
        ? '🟢 활성화됨 — AFK/idle 방지 중'
        : '🔴 비활성화됨',
    });

    const dispStatus = Object.assign(document.createElement('div'), {
      style:
        'padding:8px 14px;border-radius:8px;background:var(--background-secondary);font-size:11px;color:var(--text-muted);line-height:1.45;',
      textContent: !this.enabled
        ? '⚫ 비활성화됨 — 패치 및 주기 갱신이 꺼져 있습니다.'
        : this._dispatchPatched
          ? '✅ Flux dispatch 패치됨 — AFK·IDLE true 이벤트를 차단합니다.'
          : '⚠️ 아직 dispatch 패치 실패. Discord를 재시작하거나 잠시 후 다시 확인하세요.',
    });

    const toggle = this._buildToggle(this.enabled, (v) => {
      this.enabled = v;
      this._save();
      if (v) {
        if (!this._installDispatchPatch()) this._schedulePatchRetry();
        this._startInterval();
        if (this.useAudioKeepalive) this._startAudioKeepAlive();
        this._toast('활성화됨', { type: 'success' });
      } else {
        if (this.patchRetryTimer) {
          clearInterval(this.patchRetryTimer);
          this.patchRetryTimer = null;
        }
        this._stopInterval();
        this._stopAudioKeepAlive();
        this._stopDispatchPatch();
        this._toast('비활성화됨', { type: 'info' });
      }
      status.textContent = v
        ? '🟢 활성화됨 — AFK/idle 방지 중'
        : '🔴 비활성화됨';
      dispStatus.textContent = v
        ? this._dispatchPatched
          ? '✅ Flux dispatch 패치됨 — AFK·IDLE true 이벤트를 차단합니다.'
          : '⚠️ 아직 dispatch 패치 실패. Discord를 재시작하거나 잠시 후 다시 확인하세요.'
        : '⚫ 비활성화됨 — 패치 및 주기 갱신이 꺼져 있습니다.';
    });
    row.append(labelWrap, toggle);

    const audioRow = Object.assign(document.createElement('div'), {
      style: 'display:flex;align-items:center;justify-content:space-between;',
    });
    const audioLabel = document.createElement('div');
    audioLabel.innerHTML = `
            <div style="font-size:14px;font-weight:600;color:var(--header-primary);">무음 오디오 킵얼라이브</div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">잠금/백그라운드에서 타이머가 느려질 때 보조 (게인 0)</div>
        `;
    const audioToggle = this._buildToggle(this.useAudioKeepalive, (v) => {
      this.useAudioKeepalive = v;
      this._save();
      if (this.enabled) {
        if (v) this._startAudioKeepAlive();
        else this._stopAudioKeepAlive();
      }
      this._toast(v ? '무음 킵얼라이브 켜짐' : '무음 킵얼라이브 꺼짐', {
        type: 'info',
      });
    });
    audioRow.append(audioLabel, audioToggle);

    const sliderWrap = document.createElement('div');
    const sliderTitle = Object.assign(document.createElement('div'), {
      style:
        'font-size:14px;font-weight:600;color:var(--header-primary);margin-bottom:4px;',
      textContent: `전송 간격: ${this.intervalSecs}초`,
    });
    const sliderDesc = Object.assign(document.createElement('div'), {
      style: 'font-size:12px;color:var(--text-muted);margin-bottom:8px;',
      textContent:
        'Flux 패치와 함께 쓰이는 주기적 IDLE/AFK 갱신 간격입니다. 짧을수록 잠금 화면에서 유리할 수 있습니다.',
    });
    const slider = Object.assign(document.createElement('input'), {
      type: 'range',
      min: '10',
      max: '300',
      step: '10',
      value: this.intervalSecs,
      style: 'width:100%;accent-color:#5865F2;',
    });
    slider.addEventListener('input', () => {
      this.intervalSecs = parseInt(slider.value, 10);
      sliderTitle.textContent = `전송 간격: ${this.intervalSecs}초`;
    });
    slider.addEventListener('change', () => {
      this._save();
      if (this.enabled) this._startInterval();
    });
    sliderWrap.append(sliderTitle, sliderDesc, slider);

    const note = Object.assign(document.createElement('div'), {
      style:
        'padding:8px 14px;border-radius:8px;background:var(--background-secondary);font-size:11px;color:var(--text-muted);line-height:1.45;',
      textContent:
        'v1.4: FluxDispatcher를 actionLogger 기준으로 찾도록 수정했습니다. 서버 AFK 시간은 음성 활동(무음)만으로 판단되는 경우가 있어, 그때는 마이크 입력이 없으면 이동할 수 있습니다. 서버·봇이 강제로 이동시키는 경우에는 클라이언트만으로는 막을 수 없습니다.',
    });

    const hr = Object.assign(document.createElement('hr'), {
      style:
        'border:none;border-top:1px solid var(--background-modifier-accent);margin:0;',
    });

    const updateRow = Object.assign(document.createElement('div'), {
      style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;',
    });
    const updateLabel = Object.assign(document.createElement('div'), {
      innerHTML: `
            <div style="font-size:14px;font-weight:600;color:var(--header-primary);">업데이트 확인</div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">현재 v${this.getVersion()} · GitHub에서 자동 확인</div>
        `,
    });
    const updateBtn = Object.assign(document.createElement('button'), {
      textContent: '지금 확인',
      style:
        'padding:6px 14px;border:none;border-radius:4px;background:#5865F2;color:#fff;font-size:13px;font-weight:600;cursor:pointer;flex-shrink:0;',
    });
    updateBtn.addEventListener('click', () => this._checkForUpdatesNow());
    updateRow.append(updateLabel, updateBtn);

    const hr2 = Object.assign(document.createElement('hr'), {
      style:
        'border:none;border-top:1px solid var(--background-modifier-accent);margin:0;',
    });

    // Highlight Feature Section
    const highlightRow = Object.assign(document.createElement('div'), {
      style: 'display:flex;align-items:center;justify-content:space-between;',
    });
    const highlightLabel = document.createElement('div');
    highlightLabel.innerHTML = `
            <div style="font-size:14px;font-weight:600;color:var(--header-primary);">유저 하이라이트</div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">음성 채널 및 채팅에서 유저 강조</div>
        `;
    const highlightToggle = this._buildToggle(this.highlightEnabled, (v) => {
      this.highlightEnabled = v;
      this._save();
      if (v) {
        this._startHighlightObservers();
        this._toast('유저 하이라이트 활성화', { type: 'success' });
      } else {
        this._stopHighlightObservers();
        this._toast('유저 하이라이트 비활성화', { type: 'info' });
      }
    });
    highlightRow.append(highlightLabel, highlightToggle);

    // Color Selection
    const colorWrap = document.createElement('div');
    const colorTitle = Object.assign(document.createElement('div'), {
      style:
        'font-size:14px;font-weight:600;color:var(--header-primary);margin-bottom:8px;',
      textContent: '하이라이트 색상 선택',
    });
    const colorContainer = Object.assign(document.createElement('div'), {
      style: 'display:flex;gap:8px;flex-wrap:wrap;',
    });
    const colors = ['#b50000', '#6957ff', '#ffc31b', '#ffffff', '#000000'];
    colors.forEach((color) => {
      const colorBtn = Object.assign(document.createElement('div'), {
        style: `
          width:40px;height:40px;border-radius:4px;background-color:${color};
          border:${this.highlightColor === color ? '3px solid #5865F2' : '2px solid var(--background-modifier-accent)'};
          cursor:pointer;transition:all 0.2s;
        `,
        title: color,
      });
      colorBtn.addEventListener('click', () => {
        this.highlightColor = color;
        this._save();
        Array.from(colorContainer.children).forEach((btn) => {
          const btnColor = btn.title;
          btn.style.border = btnColor === color ? '3px solid #5865F2' : '2px solid var(--background-modifier-accent)';
        });
        this._startVoiceHighlightObserver();
        this._startChatHighlightObserver();
      });
      colorContainer.append(colorBtn);
    });
    colorWrap.append(colorTitle, colorContainer);

    // User ID Input
    const userIdWrap = document.createElement('div');
    const userIdTitle = Object.assign(document.createElement('div'), {
      style:
        'font-size:14px;font-weight:600;color:var(--header-primary);margin-bottom:4px;',
      textContent: '유저 ID (쉼표로 구분)',
    });
    const userIdDesc = Object.assign(document.createElement('div'), {
      style: 'font-size:12px;color:var(--text-muted);margin-bottom:8px;',
      textContent:
        '예: 123456789,987654321',
    });
    const userIdInput = Object.assign(document.createElement('input'), {
      type: 'text',
      placeholder: '유저 ID를 입력하세요',
      value: this.highlightUserIds.join(','),
      style:
        'width:100%;padding:8px 12px;border-radius:4px;border:1px solid var(--background-modifier-accent);background:var(--background-secondary);color:var(--text-normal);font-size:13px;',
    });
    for (const eventType of ['keydown', 'keypress', 'keyup']) {
      userIdInput.addEventListener(eventType, (event) => {
        event.stopPropagation();
      });
    }
    userIdInput.addEventListener('change', () => {
      const ids = userIdInput.value
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0);
      this.highlightUserIds = ids;
      this._save();
      this._startVoiceHighlightObserver();
      this._startChatHighlightObserver();
    });
    userIdWrap.append(userIdTitle, userIdDesc, userIdInput);

    // Chat Names Highlight Option
    const chatHighlightRow = Object.assign(document.createElement('div'), {
      style: 'display:flex;align-items:center;justify-content:space-between;',
    });
    const chatHighlightLabel = document.createElement('div');
    chatHighlightLabel.innerHTML = `
            <div style="font-size:14px;font-weight:600;color:var(--header-primary);">채팅 이름 하이라이트</div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">채팅에서 유저 이름에 하이라이트 적용</div>
        `;
    const chatHighlightToggle = this._buildToggle(this.highlightChatNames, (v) => {
      this.highlightChatNames = v;
      this._save();
      if (v) {
        this._startChatHighlightObserver();
        this._toast('채팅 이름 하이라이트 활성화', { type: 'success' });
      } else {
        if (this._chatMutationObserver) {
          this._chatMutationObserver.disconnect();
          this._chatMutationObserver = null;
        }
        // Remove existing highlights with attribute
        document.querySelectorAll('[data-shawny-highlight="chat"]').forEach((span) => {
          span.style.borderBottom = '';
          span.removeAttribute('data-shawny-highlight');
        });
        this._toast('채팅 이름 하이라이트 비활성화', { type: 'info' });
      }
    });
    chatHighlightRow.append(chatHighlightLabel, chatHighlightToggle);

    root.append(row, hr, audioRow, sliderWrap, status, dispStatus, hr2, highlightRow, colorWrap, userIdWrap, chatHighlightRow, note, hr, updateRow);
    return root;
  }

  _startHighlightObservers() {
    this._startVoiceHighlightObserver();
    this._startChatHighlightObserver();
  }

  _stopHighlightObservers() {
    if (this._voiceMutationObserver) {
      this._voiceMutationObserver.disconnect();
      this._voiceMutationObserver = null;
    }
    if (this._chatMutationObserver) {
      this._chatMutationObserver.disconnect();
      this._chatMutationObserver = null;
    }
    if (this._highlightCheckInterval) {
      clearInterval(this._highlightCheckInterval);
      this._highlightCheckInterval = null;
    }
  }

  _startVoiceHighlightObserver() {
    if (!this.highlightEnabled || this.highlightUserIds.length === 0) return;

    const applyHighlights = () => {
      // 기존 하이라이트 제거
      document.querySelectorAll('[data-shawny-highlight="voice"]').forEach((elem) => {
        elem.style.borderLeft = '';
        elem.style.borderRadius = '';
        elem.removeAttribute('data-shawny-highlight');
      });
      // 새로 적용
      for (const userId of this.highlightUserIds) {
        document.querySelectorAll(
          `div[style*="background-image"][style*="${userId}"]`
        ).forEach((elem) => {
          const parent = elem.parentElement;
          if (parent && !parent.className.includes('avatarContainer')) {
            parent.style.borderLeft = `4px solid ${this.highlightColor}`;
            parent.style.borderRadius = '4px';
            parent.setAttribute('data-shawny-highlight', 'voice');
          }
        });
      }
    };

    // debounce: MO 콜백이 연속으로 쏟아져도 16ms 후 1번만 실행
    let _rafId = null;
    const debounced = () => {
      if (_rafId) return;
      _rafId = requestAnimationFrame(() => {
        _rafId = null;
        applyHighlights();
      });
    };

    if (this._voiceMutationObserver) {
      this._voiceMutationObserver.disconnect();
    }

    // attributes 감시 제거 — 스크롤마다 수백 번 발화하는 주범
    // childList + subtree 만으로 새 음성 참여자 삽입/제거를 잡음
    this._voiceMutationObserver = new MutationObserver(debounced);
    this._voiceMutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });

    // 2초 폴링: 가상화된 목록 스크롤 보완 (MO가 삽입을 이미 잡으므로 짧을 필요 없음)
    if (this._highlightCheckInterval) {
      clearInterval(this._highlightCheckInterval);
    }
    this._highlightCheckInterval = setInterval(applyHighlights, 2000);

    applyHighlights();
  }

  _startChatHighlightObserver() {
    if (!this.highlightEnabled || !this.highlightChatNames || this.highlightUserIds.length === 0) return;

    const applyHighlights = () => {
      document.querySelectorAll('[data-shawny-highlight="chat"]').forEach((elem) => {
        elem.style.borderBottom = '';
        elem.removeAttribute('data-shawny-highlight');
      });
      for (const userId of this.highlightUserIds) {
        document.querySelectorAll(`li[data-author-id="${userId}"]`).forEach((item) => {
          const usernameSpan = item.querySelector('span[class*="username"]');
          if (usernameSpan) {
            usernameSpan.style.borderBottom = `2px solid ${this.highlightColor}`;
            usernameSpan.setAttribute('data-shawny-highlight', 'chat');
          }
        });
      }
    };

    let _rafId = null;
    const debounced = () => {
      if (_rafId) return;
      _rafId = requestAnimationFrame(() => {
        _rafId = null;
        applyHighlights();
      });
    };

    if (this._chatMutationObserver) {
      this._chatMutationObserver.disconnect();
    }

    // characterData 제거 — 타이핑마다 발화하는 주범
    // childList + subtree 만으로 새 메시지 삽입을 잡음
    this._chatMutationObserver = new MutationObserver(debounced);
    this._chatMutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });

    applyHighlights();
  }

  _buildToggle(initialValue, onChange) {
    const label = Object.assign(document.createElement('label'), {
      style:
        'position:relative;display:inline-block;width:44px;height:24px;cursor:pointer;flex-shrink:0;',
    });
    const input = Object.assign(document.createElement('input'), {
      type: 'checkbox',
      checked: initialValue,
      style: 'opacity:0;width:0;height:0;',
    });
    const track = Object.assign(document.createElement('span'), {
      style: `position:absolute;inset:0;border-radius:24px;transition:background .2s;
                    background:${initialValue ? '#5865F2' : 'var(--background-modifier-accent)'};`,
    });
    const knob = Object.assign(document.createElement('span'), {
      style: `position:absolute;top:2px;left:${initialValue ? '22px' : '2px'};
                    width:20px;height:20px;border-radius:50%;background:#fff;
                    transition:left .2s;box-shadow:0 1px 3px rgba(0,0,0,.35);`,
    });
    input.addEventListener('change', () => {
      const v = input.checked;
      track.style.background = v
        ? '#5865F2'
        : 'var(--background-modifier-accent)';
      knob.style.left = v ? '22px' : '2px';
      onChange(v);
    });
    label.append(input, track, knob);
    return label;
  }
};