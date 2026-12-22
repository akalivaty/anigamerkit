'use strict';

const BANGUMI_API_BASE = 'https://api.bgm.tv';
const BANGUMI_PRIVATE_API_BASE = 'https://next.bgm.tv';
const BANGUMI_TOKEN_PAGE_URL = 'https://next.bgm.tv/demo/access-token';
const BANGUMI_DATA_URLS = [
    'https://cdn.jsdelivr.net/npm/bangumi-data@0.3/dist/data.json',
    'https://unpkg.com/bangumi-data@0.3/dist/data.json'
];
const BANGUMI_REQUEST_TIMEOUT = 15000;
const BANGUMI_STATUS_TIMEOUT = 8000;
const BANGUMI_DATA_TIMEOUT = 30000;
const BANGUMI_DATA_TTL_MS = 24 * 60 * 60 * 1000;
const BANGUMI_DATA_CACHE_KEY = 'bangumiDataIndex';
const BANGUMI_DATA_INDEX_VERSION = 2;

const BANGUMI_COLLECTION_TYPE = {
    WISH: 1,
    COLLECT: 2,
    DOING: 3,
    ON_HOLD: 4,
    DROPPED: 5
};

const BANGUMI_COLLECTION_LABELS = {
    [BANGUMI_COLLECTION_TYPE.WISH]: '想看',
    [BANGUMI_COLLECTION_TYPE.COLLECT]: '看過',
    [BANGUMI_COLLECTION_TYPE.DOING]: '在看',
    [BANGUMI_COLLECTION_TYPE.ON_HOLD]: '擱置',
    [BANGUMI_COLLECTION_TYPE.DROPPED]: '拋棄'
};

const BANGUMI_EPISODE_COLLECTION_TYPE = {
    NOT_COLLECTED: 0,
    WISH: 1,
    DONE: 2,
    DROPPED: 3
};

const BANGUMI_EPISODE_TYPE = {
    MAIN: 0,
    SP: 1
};

// Official allowed episode comment reaction IDs from bangumi/server-private (ALLOWED_COMMON_REACTIONS)
const BANGUMI_EPISODE_REACTIONS = [
    { value: 0, bgm: 67, label: 'bgm67' },
    { value: 79, bgm: 63, label: 'bgm63' },
    { value: 54, bgm: 38, label: 'bgm38' },
    { value: 140, bgm: 124, label: 'bgm124' },
    { value: 62, bgm: 46, label: 'bgm46' },
    { value: 122, bgm: 106, label: 'bgm106' },
    { value: 104, bgm: 88, label: 'bgm88' },
    { value: 80, bgm: 64, label: 'bgm64' },
    { value: 141, bgm: 125, label: 'bgm125' },
    { value: 88, bgm: 72, label: 'bgm72' },
    { value: 85, bgm: 69, label: 'bgm69' },
    { value: 90, bgm: 74, label: 'bgm74' }
];

/**
 * Resolve a Bangumi `(bgmN)` smiley number to its official image URL.
 * @param {number} bgmNumber
 * @returns {string|null}
 **/
function getBangumiSmileUrl(bgmNumber) {
    const num = Number(bgmNumber);
    if (!Number.isInteger(num) || num < 1) {
        return null;
    }
    if (num >= 24 && num <= 125) {
        const tvIndex = String(num - 23).padStart(2, '0');
        return `https://bgm.tv/img/smiles/tv/${tvIndex}.gif`;
    }
    if (num >= 1 && num <= 23) {
        const bgmIndex = String(num).padStart(2, '0');
        return `https://bgm.tv/img/smiles/bgm/${bgmIndex}.png`;
    }
    return null;
}

/**
 * Resolve a Bangumi reaction `value` ID (from p1 episode comments) to its smiley image URL.
 * @param {number} reactionValue
 * @returns {string|null}
 **/
function getBangumiReactionSmileUrl(reactionValue) {
    const val = Number(reactionValue);
    if (!Number.isInteger(val) || val < 0) {
        return null;
    }
    const bgmNumber = val === 0 ? 67 : val - 16;
    return getBangumiSmileUrl(bgmNumber);
}

let bangumiDataIndexPromise = null;
const bangumiSubjectRelationsCache = new Map();

function getBangumiUserAgent() {
    const version = (typeof GM_info !== 'undefined' && GM_info?.script?.version)
        ? GM_info.script.version
        : '1.5.1';
    return `akalivaty/anigamerkit/${version} (https://github.com/akalivaty/anigamerkit)`;
}

class BangumiApiError extends Error {
    constructor(message, { status = 0, code = 'UNKNOWN', data = null } = {}) {
        super(message);
        this.name = 'BangumiApiError';
        this.status = status;
        this.code = code;
        this.data = data;
    }
}

/**
 * Normalize an anime title for fuzzy/exact dictionary lookup across Traditional/Simplified/punctuation variants.
 * @param {string} title
 * @returns {string}
 **/
function normalizeAnimeTitle(title) {
    return String(title ?? '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[\s\u3000]+/g, '')
        .replace(/[！!？?：:・·\-—–_~～「」『』（）()【】\[\]《》〈〉、。,.，。'"‘’“”\/\\]/g, '');
}

/**
 * Perform a cross-origin JSON request via GM_xmlhttpRequest.
 * Never logs or exposes Authorization headers.
 * @param {{ method?: string, url: string, headers?: Object, body?: Object|string|null, timeout?: number }} options
 * @returns {Promise<{ status: number, data: any }>}
 **/
function gmRequestJson({ method = 'GET', url, headers = {}, body = null, timeout = BANGUMI_REQUEST_TIMEOUT }) {
    return new Promise((resolve, reject) => {
        if (typeof GM_xmlhttpRequest !== 'function') {
            reject(new BangumiApiError('目前環境不支援 GM_xmlhttpRequest', { code: 'UNSUPPORTED' }));
            return;
        }

        const payload = body === null || body === undefined
            ? undefined
            : (typeof body === 'string' ? body : JSON.stringify(body));

        GM_xmlhttpRequest({
            method,
            url,
            headers,
            data: payload,
            timeout,
            onload: (response) => {
                const status = response.status ?? 0;
                const text = response.responseText ?? '';
                let data = null;
                if (text) {
                    try {
                        data = JSON.parse(text);
                    } catch {
                        data = text;
                    }
                }
                if (status >= 200 && status < 300) {
                    resolve({ status, data });
                    return;
                }
                const apiMessage = (data && typeof data === 'object')
                    ? (data.description || data.title || data.message || '')
                    : '';
                const rawCode = (data && typeof data === 'object' && typeof data.code === 'string') ? data.code : '';
                const code = status === 401
                    ? 'UNAUTHORIZED'
                    : status === 403
                        ? (rawCode === 'MISSING_SCOPE' ? 'MISSING_SCOPE' : 'FORBIDDEN')
                        : status === 404
                            ? 'NOT_FOUND'
                            : status === 429
                                ? 'RATE_LIMITED'
                                : status === 400
                                    ? 'BAD_REQUEST'
                                    : 'HTTP_ERROR';
                reject(new BangumiApiError(
                    apiMessage ? `HTTP ${status}: ${apiMessage}` : `HTTP ${status}`,
                    { status, code, data }
                ));
            },
            onerror: () => reject(new BangumiApiError('網路連線失敗', { code: 'NETWORK_ERROR' })),
            ontimeout: () => reject(new BangumiApiError('請求逾時', { code: 'TIMEOUT' }))
        });
    });
}

/**
 * Call a Bangumi API v0 endpoint with required User-Agent and optional Bearer token.
 * @param {string} path
 * @param {{ method?: string, token?: string, body?: Object|null, timeout?: number }} [options]
 * @returns {Promise<{ status: number, data: any }>}
 **/
function bangumiRequest(path, { method = 'GET', token = '', body = null, timeout = BANGUMI_REQUEST_TIMEOUT } = {}) {
    const headers = {
        Accept: 'application/json',
        'User-Agent': getBangumiUserAgent()
    };
    const trimmedToken = String(token ?? '').trim();
    if (trimmedToken) {
        headers.Authorization = `Bearer ${trimmedToken}`;
    }
    if (body !== null && body !== undefined) {
        headers['Content-Type'] = 'application/json';
    }
    const url = path.startsWith('http') ? path : `${BANGUMI_API_BASE}${path}`;
    return gmRequestJson({ method, url, headers, body, timeout });
}

async function bangumiGetMe(token) {
    const { data } = await bangumiRequest('/v0/me', { token });
    return data;
}

/**
 * Probe a single Bangumi API endpoint using a lightweight uncached route to verify origin reachability.
 * A 401 JSON response from /v0/me or /p1/me confirms the API server is reachable.
 * @param {string} name
 * @param {string} path
 * @param {{ token?: string, timeout?: number }} [options]
 * @returns {Promise<{ name: string, ok: boolean, status: number, code: string, authState: string, latencyMs: number, message: string }>}
 **/
async function probeBangumiEndpoint(name, path, { token = '', timeout = BANGUMI_STATUS_TIMEOUT } = {}) {
    const trimmedToken = String(token ?? '').trim();
    const startedAt = Date.now();
    try {
        const { status } = await bangumiRequest(path, { token: trimmedToken, timeout });
        return {
            name,
            ok: true,
            status,
            code: 'OK',
            authState: trimmedToken ? 'valid' : 'anonymous',
            latencyMs: Math.max(0, Date.now() - startedAt),
            message: '正常'
        };
    } catch (error) {
        const latencyMs = Math.max(0, Date.now() - startedAt);
        const status = error instanceof BangumiApiError ? error.status : 0;
        const code = error instanceof BangumiApiError ? error.code : 'UNKNOWN';
        const data = error instanceof BangumiApiError ? error.data : null;
        if (status === 401 && typeof data !== 'string') {
            return {
                name,
                ok: true,
                status,
                code: trimmedToken ? 'UNAUTHORIZED' : 'OK',
                authState: trimmedToken ? 'invalid' : 'anonymous',
                latencyMs,
                message: trimmedToken ? '連線正常（Token 無效）' : '正常'
            };
        }
        return {
            name,
            ok: false,
            status,
            code,
            authState: trimmedToken ? 'unknown' : 'anonymous',
            latencyMs,
            message: error?.message || '連線失敗'
        };
    }
}

/**
 * Check live availability and latency of both Bangumi APIs (api.bgm.tv and next.bgm.tv).
 * @param {{ token?: string, timeout?: number }} [options]
 * @returns {Promise<{ ok: boolean, partial: boolean, tokenInvalid: boolean, checkedAt: number, endpoints: Array<Object>, api: Object, commentsApi: Object }>}
 **/
async function bangumiCheckApiStatus({ token = '', timeout = BANGUMI_STATUS_TIMEOUT } = {}) {
    const [api, commentsApi] = await Promise.all([
        probeBangumiEndpoint('api.bgm.tv', '/v0/me', { token, timeout }),
        probeBangumiEndpoint('next.bgm.tv', `${BANGUMI_PRIVATE_API_BASE}/p1/me`, { token, timeout })
    ]);
    const endpoints = [api, commentsApi];
    const ok = api.ok && commentsApi.ok;
    const partial = !ok && (api.ok || commentsApi.ok);
    const tokenInvalid = endpoints.some((ep) => ep.authState === 'invalid');
    return {
        ok,
        partial,
        tokenInvalid,
        checkedAt: Date.now(),
        endpoints,
        api,
        commentsApi
    };
}

/**
 * Format a bangumiCheckApiStatus result into a concise status summary and severity level.
 * @param {Object} result
 * @returns {{ level: 'ok'|'warn'|'error', summary: string, details: string }}
 **/
function formatBangumiApiStatusResult(result) {
    if (!result || !Array.isArray(result.endpoints)) {
        return { level: 'error', summary: 'Bangumi API 狀態未知', details: '' };
    }
    const details = result.endpoints
        .map((ep) => (ep.ok ? `${ep.name} ${ep.latencyMs}ms` : `${ep.name} ${ep.message}`))
        .join(' · ');
    if (result.ok && result.tokenInvalid) {
        return {
            level: 'warn',
            summary: `Bangumi API 正常，但 Token 無效（${details}）`,
            details
        };
    }
    if (result.ok) {
        return {
            level: 'ok',
            summary: `Bangumi API 正常（${details}）`,
            details
        };
    }
    if (result.partial) {
        return {
            level: 'warn',
            summary: `Bangumi API 部分異常（${details}）`,
            details
        };
    }
    return {
        level: 'error',
        summary: `無法連線 Bangumi API（${details}）`,
        details
    };
}

async function bangumiSearchSubjects(keyword, { token = '', limit = 10 } = {}) {
    const query = String(keyword ?? '').trim();
    if (!query) {
        return [];
    }
    const { data } = await bangumiRequest(`/v0/search/subjects?limit=${encodeURIComponent(limit)}`, {
        method: 'POST',
        token,
        body: {
            keyword: query,
            sort: 'match',
            filter: {
                type: [2]
            }
        }
    });
    return Array.isArray(data?.data) ? data.data : [];
}

async function bangumiGetSubject(subjectId, { token = '' } = {}) {
    const { data } = await bangumiRequest(`/v0/subjects/${encodeURIComponent(subjectId)}`, { token });
    return data;
}

/**
 * Fetch related Bangumi subjects (e.g., 前传 / 续集) with in-memory session caching.
 * @param {number} subjectId
 * @param {{ token?: string, forceReload?: boolean }} [options]
 * @returns {Promise<Array<Object>>}
 **/
async function bangumiGetSubjectRelations(subjectId, { token = '', forceReload = false } = {}) {
    const id = Number(subjectId);
    if (!Number.isSafeInteger(id) || id <= 0) {
        return [];
    }
    if (!forceReload && bangumiSubjectRelationsCache.has(id)) {
        return bangumiSubjectRelationsCache.get(id);
    }
    const { data } = await bangumiRequest(`/v0/subjects/${encodeURIComponent(id)}/subjects`, { token });
    const list = Array.isArray(data) ? data : [];
    bangumiSubjectRelationsCache.set(id, list);
    return list;
}

/**
 * Fetch the user's collection record for a subject. Returns null when not collected (404).
 * @param {string|number} userKey - username or numeric user ID from /v0/me
 * @param {number} subjectId
 * @param {string} token
 * @returns {Promise<Object|null>}
 **/
async function bangumiGetUserCollection(userKey, subjectId, token) {
    try {
        const { data } = await bangumiRequest(
            `/v0/users/${encodeURIComponent(userKey)}/collections/${encodeURIComponent(subjectId)}`,
            { token }
        );
        return data;
    } catch (error) {
        if (error instanceof BangumiApiError && error.status === 404) {
            return null;
        }
        throw error;
    }
}

/**
 * Create or update a user's subject collection.
 * Pass only the intended fields when creating, or preserve existing fields when updating.
 * @param {number} subjectId
 * @param {Object} payload
 * @param {string} token
 **/
async function bangumiUpsertUserCollection(subjectId, payload, token) {
    await bangumiRequest(`/v0/users/-/collections/${encodeURIComponent(subjectId)}`, {
        method: 'POST',
        token,
        body: payload
    });
}

/**
 * Fetch episodes along with the user's watched status for a collected subject.
 * Paginates up to 500 episodes so long-running series are covered.
 * @param {number} subjectId
 * @param {string} token
 * @returns {Promise<Array<{ episode: Object, type: number }>>}
 **/
async function bangumiGetUserEpisodeCollections(subjectId, token) {
    const limit = 100;
    const maxPages = 5;
    const all = [];

    for (let page = 0; page < maxPages; page += 1) {
        const offset = page * limit;
        const { data } = await bangumiRequest(
            `/v0/users/-/collections/${encodeURIComponent(subjectId)}/episodes?limit=${limit}&offset=${offset}`,
            { token }
        );
        const batch = Array.isArray(data?.data) ? data.data : [];
        all.push(...batch);
        const total = Number(data?.total ?? batch.length);
        if (batch.length < limit || all.length >= total) {
            break;
        }
    }

    return all;
}

/**
 * Fallback episode listing when the subject is not yet in the user's collection.
 * Normalized to the same `{ episode, type }` shape as bangumiGetUserEpisodeCollections.
 * @param {number} subjectId
 * @param {{ token?: string }} [options]
 * @returns {Promise<Array<{ episode: Object, type: number }>>}
 **/
async function bangumiGetEpisodes(subjectId, { token = '' } = {}) {
    const limit = 100;
    const maxPages = 5;
    const all = [];

    for (let page = 0; page < maxPages; page += 1) {
        const offset = page * limit;
        const { data } = await bangumiRequest(
            `/v0/episodes?subject_id=${encodeURIComponent(subjectId)}&limit=${limit}&offset=${offset}`,
            { token }
        );
        const batch = Array.isArray(data?.data) ? data.data : [];
        all.push(...batch.map((episode) => ({
            episode,
            type: BANGUMI_EPISODE_COLLECTION_TYPE.NOT_COLLECTED
        })));
        const total = Number(data?.total ?? batch.length);
        if (batch.length < limit || all.length >= total) {
            break;
        }
    }

    return all;
}

async function bangumiUpdateEpisodeCollection(episodeId, type, token) {
    await bangumiRequest(`/v0/users/-/collections/-/episodes/${encodeURIComponent(episodeId)}`, {
        method: 'PUT',
        token,
        body: { type }
    });
}

async function bangumiBatchUpdateEpisodeCollections(subjectId, episodeIds, type, token) {
    if (!Array.isArray(episodeIds) || episodeIds.length === 0) {
        return;
    }
    await bangumiRequest(`/v0/users/-/collections/${encodeURIComponent(subjectId)}/episodes`, {
        method: 'PATCH',
        token,
        body: {
            episode_id: episodeIds,
            type
        }
    });
}

/**
 * Fetch episode comments (吐槽箱) from Bangumi's next.bgm.tv p1 API.
 * Works anonymously; optionally attaches a Bearer token when logged in.
 * @param {number} episodeId
 * @param {{ token?: string }} [options]
 * @returns {Promise<Array<Object>>}
 **/
async function bangumiGetEpisodeComments(episodeId, { token = '' } = {}) {
    try {
        const { data } = await bangumiRequest(
            `${BANGUMI_PRIVATE_API_BASE}/p1/episodes/${encodeURIComponent(episodeId)}/comments`,
            { token }
        );
        return Array.isArray(data) ? data : [];
    } catch (error) {
        if (error instanceof BangumiApiError && error.status === 404) {
            return [];
        }
        throw error;
    }
}

/**
 * Add or change the authenticated user's reaction on an episode comment.
 * @param {number} commentId
 * @param {number} value
 * @param {string} token
 **/
async function bangumiLikeEpisodeComment(commentId, value, token) {
    await bangumiRequest(
        `${BANGUMI_PRIVATE_API_BASE}/p1/episodes/-/comments/${encodeURIComponent(commentId)}/like`,
        {
            method: 'PUT',
            token,
            body: { value: Number(value) }
        }
    );
}

/**
 * Remove the authenticated user's reaction from an episode comment.
 * @param {number} commentId
 * @param {string} token
 **/
async function bangumiUnlikeEpisodeComment(commentId, token) {
    await bangumiRequest(
        `${BANGUMI_PRIVATE_API_BASE}/p1/episodes/-/comments/${encodeURIComponent(commentId)}/like`,
        {
            method: 'DELETE',
            token
        }
    );
}

/**
 * Extract a compact lookup index from bangumi-data's dist/data.json so GM storage stays small.
 * @param {{ items?: Array<Object> }} rawData
 * @returns {{ byGamerId: Object<string, number>, byTitle: Object<string, number>, itemCount: number, gamerCount: number, fetchedAt: number }}
 **/
function buildBangumiDataIndex(rawData, now = Date.now()) {
    const items = Array.isArray(rawData?.items) ? rawData.items : [];
    const byGamerId = Object.create(null);
    const gamerIdLists = Object.create(null);
    const byTitle = Object.create(null);
    let itemCount = 0;
    let gamerCount = 0;

    for (const item of items) {
        const sites = Array.isArray(item?.sites) ? item.sites : [];
        const bgmSite = sites.find((site) => site?.site === 'bangumi' && /^\d+$/.test(String(site.id ?? '')));
        if (!bgmSite) {
            continue;
        }
        const subjectId = Number(bgmSite.id);
        itemCount += 1;

        for (const site of sites) {
            if ((site?.site === 'gamer' || site?.site === 'gamer_hk') && /^\d+$/.test(String(site.id ?? ''))) {
                const gamerId = String(site.id);
                if (!(gamerId in byGamerId)) {
                    byGamerId[gamerId] = subjectId;
                    gamerIdLists[gamerId] = [subjectId];
                    gamerCount += 1;
                } else if (!gamerIdLists[gamerId].includes(subjectId)) {
                    gamerIdLists[gamerId].push(subjectId);
                }
            }
        }

        const candidateTitles = [
            ...(Array.isArray(item?.titleTranslate?.['zh-Hant']) ? item.titleTranslate['zh-Hant'] : []),
            ...(Array.isArray(item?.titleTranslate?.['zh-Hans']) ? item.titleTranslate['zh-Hans'] : []),
            item?.title
        ];
        for (const candidate of candidateTitles) {
            const normalized = normalizeAnimeTitle(candidate);
            if (normalized && !(normalized in byTitle)) {
                byTitle[normalized] = subjectId;
            }
        }
    }

    const byGamerIds = Object.create(null);
    for (const [gamerId, ids] of Object.entries(gamerIdLists)) {
        if (ids.length > 1) {
            byGamerIds[gamerId] = ids;
        }
    }

    return {
        version: BANGUMI_DATA_INDEX_VERSION,
        byGamerId: { ...byGamerId },
        byGamerIds: { ...byGamerIds },
        byTitle: { ...byTitle },
        itemCount,
        gamerCount,
        fetchedAt: now
    };
}

function getCachedBangumiDataIndex() {
    const cached = GM_getValue(BANGUMI_DATA_CACHE_KEY, null);
    if (!cached || typeof cached !== 'object' || !cached.byGamerId || !cached.byTitle) {
        return null;
    }
    return cached;
}

/**
 * Load the compact bangumi-data index from GM storage, refreshing from CDN when stale or forced.
 * @param {{ forceRefresh?: boolean }} [options]
 * @returns {Promise<Object|null>}
 **/
async function loadBangumiDataIndex({ forceRefresh = false } = {}) {
    const cached = getCachedBangumiDataIndex();
    if (
        !forceRefresh
        && cached
        && cached.version === BANGUMI_DATA_INDEX_VERSION
        && (Date.now() - Number(cached.fetchedAt || 0)) < BANGUMI_DATA_TTL_MS
    ) {
        return cached;
    }

    if (bangumiDataIndexPromise) {
        return bangumiDataIndexPromise;
    }

    bangumiDataIndexPromise = (async () => {
        let lastError = null;
        for (const url of BANGUMI_DATA_URLS) {
            try {
                const { data } = await gmRequestJson({
                    method: 'GET',
                    url,
                    headers: { Accept: 'application/json' },
                    timeout: BANGUMI_DATA_TIMEOUT
                });
                const index = buildBangumiDataIndex(data);
                if (index.itemCount > 0) {
                    GM_setValue(BANGUMI_DATA_CACHE_KEY, index);
                    return index;
                }
            } catch (error) {
                lastError = error;
            }
        }
        if (cached) {
            return cached;
        }
        if (lastError) {
            console.error('Failed to load bangumi-data index:', lastError);
        }
        return null;
    })();

    try {
        return await bangumiDataIndexPromise;
    } finally {
        bangumiDataIndexPromise = null;
    }
}
