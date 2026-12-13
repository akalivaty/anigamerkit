'use strict';

const BANGUMI_STORAGE_KEYS = {
    TOKEN: 'bangumiToken',
    USER: 'bangumiUser',
    TOKEN_INVALID: 'bangumiTokenInvalid',
    SYNC_MODE: 'bangumiSyncMode',
    AUTO_THRESHOLD: 'bangumiAutoThreshold',
    AUTO_ADD_COLLECTION: 'bangumiAutoAddCollection',
    AUTO_COMPLETE_SUBJECT: 'bangumiAutoCompleteSubject',
    SUBJECT_MAPPINGS: 'bangumiSubjectMappings',
    WATCH_HISTORY: 'bangumiWatchHistory'
};

const BANGUMI_SYNC_DEFAULTS = {
    syncMode: 'auto',
    autoThreshold: 80,
    autoAddCollection: true,
    autoCompleteSubject: false
};

const BANGUMI_MAX_HISTORY = 300;
const BANGUMI_MAX_MAPPINGS = 500;
const BANGUMI_REMAINING_SECONDS_THRESHOLD = 90;
const BANGUMI_MIN_VIDEO_DURATION = 30;
const BANGUMI_MIN_WATCHED_SECONDS_FOR_REMAINING = 30;
const BANGUMI_TIMEUPDATE_THROTTLE_MS = 2000;
const BANGUMI_CONFIG_CHANGED_EVENT = 'anigamerkit:bangumi-config-changed';
const BANGUMI_MAPPING_CHANGED_EVENT = 'anigamerkit:bangumi-mapping-changed';

let activeBangumiController = null;

/**
 * Parse AniGamer's video title (e.g. "葬送的芙莉蓮 [1]", "作品名稱 [12.5]", "作品名稱 [OVA]").
 * @param {string} rawTitle
 * @returns {{ title: string, episodeLabel: string, episodeNumber: number|null, episodeKind: 'main'|'special_number'|'movie'|'special'|'unknown' }}
 **/
function parseAnimeTitleAndEpisode(rawTitle) {
    const cleaned = String(rawTitle ?? '').replace(/\s+/g, ' ').trim();
    if (!cleaned) {
        return { title: '', episodeLabel: '', episodeNumber: null, episodeKind: 'unknown' };
    }

    const bracketMatch = cleaned.match(/^(.*?)\s*[\[【]\s*([^\]】]+?)\s*[\]】]\s*$/);
    if (!bracketMatch) {
        return { title: cleaned, episodeLabel: '', episodeNumber: null, episodeKind: 'unknown' };
    }

    const title = bracketMatch[1].trim();
    const episodeLabel = bracketMatch[2].trim();

    if (/^(?:電影|劇場版|電影版|movie)$/i.test(episodeLabel)) {
        return { title, episodeLabel, episodeNumber: null, episodeKind: 'movie' };
    }

    const pureNumberMatch = episodeLabel.match(/^第?\s*(\d+(?:\.\d+)?)\s*[話话集]?$/);
    if (pureNumberMatch) {
        const episodeNumber = Number(pureNumberMatch[1]);
        const isWholePositive = Number.isInteger(episodeNumber) && episodeNumber > 0;
        return {
            title,
            episodeLabel,
            episodeNumber,
            episodeKind: isWholePositive ? 'main' : 'special_number'
        };
    }

    return { title, episodeLabel, episodeNumber: null, episodeKind: 'special' };
}

/**
 * Extract Bahamut's stable anime work ID (acg_sn) from the page's ACG Detail / animeRef links.
 * @param {Document} doc
 * @returns {string|null}
 **/
function extractAcgSnFromDocument(doc) {
    if (!doc?.querySelectorAll) {
        return null;
    }
    const links = doc.querySelectorAll('a[href*="acgDetail.php"], a[href*="animeRef.php"]');
    for (const link of links) {
        const href = link.getAttribute('href') || '';
        try {
            const url = new URL(href, 'https://ani.gamer.com.tw');
            const candidate = url.pathname.includes('acgDetail.php')
                ? url.searchParams.get('s')
                : url.searchParams.get('sn');
            if (candidate && /^\d+$/.test(candidate)) {
                return candidate;
            }
        } catch {
            // Ignore malformed URLs
        }
    }
    return null;
}

function getAnimeKey({ acgSn, title }) {
    if (acgSn && /^\d+$/.test(String(acgSn))) {
        return `acg:${acgSn}`;
    }
    const normalized = normalizeAnimeTitle(title);
    return normalized ? `title:${normalized}` : '';
}

/**
 * Parse a Bangumi subject ID from either a numeric string or a Bangumi subject URL.
 * @param {string} input
 * @returns {number|null}
 **/
function parseBangumiSubjectIdInput(input) {
    const trimmed = String(input ?? '').trim();
    if (!trimmed) {
        return null;
    }
    if (/^\d+$/.test(trimmed)) {
        const id = Number(trimmed);
        return Number.isSafeInteger(id) && id > 0 ? id : null;
    }
    const urlMatch = trimmed.match(/^(?:https?:\/\/)?(?:bgm\.tv|bangumi\.tv|chii\.in)\/subject\/(\d+)(?:[/?#].*)?$/i);
    if (urlMatch) {
        const id = Number(urlMatch[1]);
        return Number.isSafeInteger(id) && id > 0 ? id : null;
    }
    return null;
}

/**
 * Score Bangumi search results against AniGamer's anime title and return the best match.
 * @param {Array<Object>} subjects
 * @param {string} title
 * @returns {Object|null}
 **/
function pickBestSearchSubject(subjects, title) {
    if (!Array.isArray(subjects) || subjects.length === 0) {
        return null;
    }
    const target = normalizeAnimeTitle(title);
    if (!target) {
        return subjects[0];
    }

    let best = subjects[0];
    let bestScore = -1;

    subjects.forEach((subject, index) => {
        const names = [subject?.name_cn, subject?.name].map(normalizeAnimeTitle).filter(Boolean);
        let score = 0;
        for (const candidate of names) {
            if (candidate === target) {
                score = Math.max(score, 100);
            } else if (candidate.includes(target) || target.includes(candidate)) {
                const ratio = Math.min(candidate.length, target.length) / Math.max(candidate.length, target.length);
                score = Math.max(score, 50 + Math.round(ratio * 35));
            }
        }
        // Slight tie-breaker toward Bangumi's own relevance order
        score -= index * 0.5;
        if (score > bestScore) {
            bestScore = score;
            best = subject;
        }
    });

    return best;
}

/**
 * Match a parsed AniGamer episode against Bangumi episode collection entries.
 * Each entry has the shape `{ episode: { id, type, sort, ep, name, name_cn }, type }`.
 * @param {Array<{ episode: Object, type: number }>} episodeItems
 * @param {{ episodeNumber: number|null, episodeKind: string }} parsedEpisode
 * @param {number} [offset]
 * @returns {{ episode: Object, type: number }|null}
 **/
function matchBangumiEpisode(episodeItems, parsedEpisode, offset = 0) {
    if (!Array.isArray(episodeItems) || episodeItems.length === 0 || !parsedEpisode) {
        return null;
    }

    const safeOffset = Number.isFinite(Number(offset)) ? Number(offset) : 0;
    const mainEpisodes = episodeItems.filter((item) => item?.episode?.type === BANGUMI_EPISODE_TYPE.MAIN);
    const spEpisodes = episodeItems.filter((item) => item?.episode?.type === BANGUMI_EPISODE_TYPE.SP);
    const approxEqual = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-6;

    if (parsedEpisode.episodeKind === 'movie') {
        return mainEpisodes.length === 1 ? mainEpisodes[0] : null;
    }

    if (parsedEpisode.episodeKind === 'main' && parsedEpisode.episodeNumber !== null) {
        const target = parsedEpisode.episodeNumber + safeOffset;
        return mainEpisodes.find((item) => approxEqual(Number(item.episode.sort), target))
            || mainEpisodes.find((item) => approxEqual(Number(item.episode.ep), target))
            || null;
    }

    if (parsedEpisode.episodeKind === 'special_number' && parsedEpisode.episodeNumber !== null) {
        const target = parsedEpisode.episodeNumber + safeOffset;
        return mainEpisodes.find((item) => approxEqual(Number(item.episode.sort), target))
            || spEpisodes.find((item) => approxEqual(Number(item.episode.sort), target))
            || spEpisodes.find((item) => approxEqual(Number(item.episode.ep), target))
            || null;
    }

    // Do not blindly guess OVA / SP / multi-episode labels
    return null;
}

/**
 * Decide whether the current playback position meets the auto-sync threshold.
 * @param {{ currentTime: number, duration: number, isAdPlaying: boolean, hasStarted: boolean, thresholdPercent: number, alreadySynced: boolean }} state
 * @returns {boolean}
 **/
function shouldTriggerAutoSync({
    currentTime,
    duration,
    isAdPlaying,
    hasStarted,
    thresholdPercent = BANGUMI_SYNC_DEFAULTS.autoThreshold,
    alreadySynced = false
}) {
    if (alreadySynced || isAdPlaying || !hasStarted) {
        return false;
    }
    if (!Number.isFinite(duration) || !Number.isFinite(currentTime) || duration < BANGUMI_MIN_VIDEO_DURATION) {
        return false;
    }
    const clampedThreshold = Math.min(100, Math.max(10, Number(thresholdPercent) || BANGUMI_SYNC_DEFAULTS.autoThreshold));
    const progressPercent = (currentTime / duration) * 100;
    if (progressPercent >= clampedThreshold) {
        return true;
    }
    const remaining = duration - currentTime;
    return remaining <= BANGUMI_REMAINING_SECONDS_THRESHOLD && currentTime >= BANGUMI_MIN_WATCHED_SECONDS_FOR_REMAINING;
}

/**
 * Insert or update a watch history record (newest first), keeping at most maxEntries items.
 * @param {Array<Object>} history
 * @param {Object} entry
 * @param {number} [maxEntries]
 * @returns {Array<Object>}
 **/
function upsertWatchHistory(history, entry, maxEntries = BANGUMI_MAX_HISTORY) {
    const list = Array.isArray(history) ? history.filter((item) => item && typeof item === 'object') : [];
    const key = entry?.sn ? String(entry.sn) : '';
    const existingIndex = key ? list.findIndex((item) => String(item.sn) === key) : -1;
    const merged = existingIndex >= 0
        ? { ...list[existingIndex], ...entry }
        : { ...entry };
    const rest = existingIndex >= 0
        ? [...list.slice(0, existingIndex), ...list.slice(existingIndex + 1)]
        : list;
    return [merged, ...rest].slice(0, maxEntries);
}

/**
 * Derive the toolbar button label, tooltip, and active state from the current sync state.
 * @param {Object} state
 * @returns {{ label: string, title: string, active: boolean }}
 **/
function getBangumiToolbarButtonState(state) {
    if (!state || !state.loggedIn) {
        return {
            label: 'BGM: 未登入',
            title: '點擊登入或設定 Bangumi 觀看進度同步',
            active: false
        };
    }
    if (state.tokenInvalid) {
        return {
            label: 'BGM: 憑證過期',
            title: 'Bangumi Access Token 已失效，點擊重新輸入',
            active: false
        };
    }
    if (state.loading) {
        return {
            label: 'BGM: 同步中…',
            title: '正在載入 Bangumi 條目與集數資訊',
            active: false
        };
    }
    if (!state.subject) {
        return {
            label: 'BGM: 未配對',
            title: '找不到對應的 Bangumi 條目，點擊手動指定',
            active: false
        };
    }
    const subjectName = state.subject.name_cn || state.subject.name || `#${state.subject.id}`;
    if (!state.matchedEpisode) {
        return {
            label: 'BGM: 需手動確認',
            title: `已配對《${subjectName}》，但無法自動對應此集，點擊手動選擇集數`,
            active: false
        };
    }
    const epNum = state.matchedEpisode.episode?.sort ?? state.episodeLabel ?? '?';
    const isDone = state.matchedEpisode.type === BANGUMI_EPISODE_COLLECTION_TYPE.DONE;
    return {
        label: isDone ? `BGM: #${epNum} ✓` : `BGM: #${epNum}`,
        title: isDone
            ? `《${subjectName}》第 ${epNum} 集已標記看過（點擊管理或查看歷史）`
            : `《${subjectName}》第 ${epNum} 集尚未標記看過（點擊手動標記或管理）`,
        active: isDone
    };
}

function getBangumiConfig() {
    const token = String(GM_getValue(BANGUMI_STORAGE_KEYS.TOKEN, '') || '').trim();
    const user = GM_getValue(BANGUMI_STORAGE_KEYS.USER, null);
    const tokenInvalid = Boolean(GM_getValue(BANGUMI_STORAGE_KEYS.TOKEN_INVALID, false));
    const syncMode = GM_getValue(BANGUMI_STORAGE_KEYS.SYNC_MODE, BANGUMI_SYNC_DEFAULTS.syncMode) === 'manual'
        ? 'manual'
        : 'auto';
    const rawThreshold = Number(GM_getValue(BANGUMI_STORAGE_KEYS.AUTO_THRESHOLD, BANGUMI_SYNC_DEFAULTS.autoThreshold));
    const autoThreshold = Number.isInteger(rawThreshold) && rawThreshold >= 10 && rawThreshold <= 100
        ? rawThreshold
        : BANGUMI_SYNC_DEFAULTS.autoThreshold;
    const autoAddCollection = Boolean(
        GM_getValue(BANGUMI_STORAGE_KEYS.AUTO_ADD_COLLECTION, BANGUMI_SYNC_DEFAULTS.autoAddCollection)
    );
    const autoCompleteSubject = Boolean(
        GM_getValue(BANGUMI_STORAGE_KEYS.AUTO_COMPLETE_SUBJECT, BANGUMI_SYNC_DEFAULTS.autoCompleteSubject)
    );

    return {
        token,
        user: user && typeof user === 'object' ? user : null,
        tokenInvalid,
        loggedIn: Boolean(token && user),
        syncMode,
        autoThreshold,
        autoAddCollection,
        autoCompleteSubject
    };
}

function getBangumiUserKey(user) {
    if (!user) {
        return '';
    }
    return String(user.username || user.id || '');
}

function getBangumiSubjectMappings() {
    const stored = GM_getValue(BANGUMI_STORAGE_KEYS.SUBJECT_MAPPINGS, {});
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
}

function saveBangumiSubjectMapping(animeKey, mapping) {
    if (!animeKey) {
        return;
    }
    const latest = { ...getBangumiSubjectMappings() };
    if (mapping === null) {
        delete latest[animeKey];
    } else {
        latest[animeKey] = {
            ...mapping,
            updatedAt: Date.now()
        };
    }

    const entries = Object.entries(latest);
    if (entries.length > BANGUMI_MAX_MAPPINGS) {
        entries.sort((a, b) => Number(b[1]?.updatedAt || 0) - Number(a[1]?.updatedAt || 0));
        const trimmed = Object.fromEntries(entries.slice(0, BANGUMI_MAX_MAPPINGS));
        GM_setValue(BANGUMI_STORAGE_KEYS.SUBJECT_MAPPINGS, trimmed);
        return;
    }
    GM_setValue(BANGUMI_STORAGE_KEYS.SUBJECT_MAPPINGS, latest);
}

function getBangumiWatchHistory() {
    const stored = GM_getValue(BANGUMI_STORAGE_KEYS.WATCH_HISTORY, []);
    return Array.isArray(stored) ? stored : [];
}

function recordBangumiWatchHistory(entry) {
    const latest = getBangumiWatchHistory();
    const updated = upsertWatchHistory(latest, {
        watchedAt: Date.now(),
        ...entry
    }, BANGUMI_MAX_HISTORY);
    GM_setValue(BANGUMI_STORAGE_KEYS.WATCH_HISTORY, updated);
    return updated;
}

function buildCollectionPayloadPreservingExisting(existingCollection, nextType) {
    if (!existingCollection || typeof existingCollection !== 'object') {
        return { type: nextType };
    }
    const payload = { type: nextType };
    if (Number.isInteger(existingCollection.rate) && existingCollection.rate >= 0) {
        payload.rate = existingCollection.rate;
    }
    if (typeof existingCollection.comment === 'string') {
        payload.comment = existingCollection.comment;
    }
    if (Array.isArray(existingCollection.tags)) {
        payload.tags = existingCollection.tags;
    }
    if (typeof existingCollection.private === 'boolean') {
        payload.private = existingCollection.private;
    }
    return payload;
}

function isPlayerPlayingAd() {
    const player = document.querySelector('.video-js');
    if (!player) {
        return false;
    }
    return player.classList.contains('vjs-anigamer-m3u8-ad-playing');
}

function hasPlayerStarted() {
    const player = document.querySelector('.video-js');
    return Boolean(player?.classList.contains('vjs-has-started'));
}

function readCurrentAnimeContext() {
    const sn = getCurrentVideoSn();
    const rawTitle = document.querySelector('.anime_name h1')?.textContent?.trim() || '';
    const parsed = parseAnimeTitleAndEpisode(rawTitle);
    const acgSn = extractAcgSnFromDocument(document);
    const animeKey = getAnimeKey({ acgSn, title: parsed.title });
    return {
        sn,
        acgSn,
        animeKey,
        rawTitle,
        ...parsed
    };
}

/**
 * Resolve the Bangumi subject ID and episode offset for an AniGamer video context.
 * Checks saved manual/cached mappings, bangumi-data index, then Bangumi subject search.
 * Works both with and without an access token.
 * @param {Object} context
 * @param {{ token?: string }} [config]
 * @returns {Promise<{ subjectId: number|null, offset: number, source: string }>}
 **/
async function resolveBangumiSubjectForContext(context, config = {}) {
    const mappings = getBangumiSubjectMappings();
    const saved = context?.animeKey ? mappings[context.animeKey] : null;
    if (saved?.subjectId) {
        return { subjectId: Number(saved.subjectId), offset: Number(saved.offset || 0), source: 'cache' };
    }

    const dataIndex = await loadBangumiDataIndex();
    if (dataIndex) {
        if (context?.acgSn && dataIndex.byGamerId?.[context.acgSn]) {
            return { subjectId: Number(dataIndex.byGamerId[context.acgSn]), offset: 0, source: 'bangumi-data-id' };
        }
        const normalized = normalizeAnimeTitle(context?.title);
        if (normalized && dataIndex.byTitle?.[normalized]) {
            return { subjectId: Number(dataIndex.byTitle[normalized]), offset: 0, source: 'bangumi-data-title' };
        }
    }

    if (context?.title) {
        const token = config?.tokenInvalid ? '' : (config?.token || '');
        const results = await bangumiSearchSubjects(context.title, { token, limit: 8 });
        const best = pickBestSearchSubject(results, context.title);
        if (best?.id) {
            if (context.animeKey) {
                saveBangumiSubjectMapping(context.animeKey, {
                    subjectId: Number(best.id),
                    offset: 0,
                    title: best.name_cn || best.name || context.title,
                    manual: false
                });
            }
            return { subjectId: Number(best.id), offset: 0, source: 'search' };
        }
    }

    return { subjectId: null, offset: 0, source: 'none' };
}

function createBangumiSyncController() {
    const state = {
        context: null,
        subject: null,
        collection: null,
        episodes: [],
        matchedEpisode: null,
        offset: 0,
        loading: false,
        syncedSns: new Set(),
        syncingSn: null,
        subjectCache: new Map(),
        listeners: new Set(),
        resolveVersion: 0
    };

    const notify = () => {
        const config = getBangumiConfig();
        const snapshot = {
            ...state,
            ...config,
            episodeLabel: state.context?.episodeLabel || ''
        };
        state.listeners.forEach((listener) => listener(snapshot));
    };

    const markTokenInvalid = () => {
        GM_setValue(BANGUMI_STORAGE_KEYS.TOKEN_INVALID, true);
        showFloatingMessage('Bangumi Token 已失效，請在設定中重新輸入', 3500);
        notify();
    };

    async function resolveSubjectId(context, config) {
        return resolveBangumiSubjectForContext(context, config);
    }

    async function loadSubjectBundle(subjectId, config, { forceReload = false } = {}) {
        const cacheKey = `${subjectId}:${config.loggedIn ? getBangumiUserKey(config.user) : 'anon'}`;
        if (!forceReload && state.subjectCache.has(cacheKey)) {
            return state.subjectCache.get(cacheKey);
        }

        const subject = await bangumiGetSubject(subjectId, { token: config.token });
        let collection = null;
        let episodes = [];

        if (config.loggedIn && !config.tokenInvalid) {
            const userKey = getBangumiUserKey(config.user);
            collection = await bangumiGetUserCollection(userKey, subjectId, config.token);
            if (collection) {
                episodes = await bangumiGetUserEpisodeCollections(subjectId, config.token);
            } else {
                episodes = await bangumiGetEpisodes(subjectId, { token: config.token });
            }
        } else {
            episodes = await bangumiGetEpisodes(subjectId);
        }

        const bundle = { subject, collection, episodes };
        state.subjectCache.set(cacheKey, bundle);
        return bundle;
    }

    async function refreshCurrentEpisode({ forceReloadSubject = false } = {}) {
        const version = ++state.resolveVersion;
        const context = readCurrentAnimeContext();
        state.context = context;

        const config = getBangumiConfig();
        if (!config.loggedIn || config.tokenInvalid) {
            state.subject = null;
            state.collection = null;
            state.episodes = [];
            state.matchedEpisode = null;
            state.loading = false;
            notify();
            return;
        }

        if (!context.sn || !context.title) {
            state.loading = false;
            notify();
            return;
        }

        state.loading = true;
        notify();

        try {
            const resolved = await resolveSubjectId(context, config);
            if (version !== state.resolveVersion) {
                return;
            }
            state.offset = resolved.offset;
            if (!resolved.subjectId) {
                state.subject = null;
                state.collection = null;
                state.episodes = [];
                state.matchedEpisode = null;
                state.loading = false;
                notify();
                return;
            }

            const bundle = await loadSubjectBundle(resolved.subjectId, config, { forceReload: forceReloadSubject });
            if (version !== state.resolveVersion) {
                return;
            }
            state.subject = bundle.subject;
            state.collection = bundle.collection;
            state.episodes = bundle.episodes;
            state.matchedEpisode = matchBangumiEpisode(bundle.episodes, context, state.offset);
        } catch (error) {
            if (version !== state.resolveVersion) {
                return;
            }
            if (error instanceof BangumiApiError && error.status === 401) {
                markTokenInvalid();
                return;
            }
            console.error('Failed to resolve Bangumi episode:', error);
        } finally {
            if (version === state.resolveVersion) {
                state.loading = false;
                notify();
            }
        }
    }

    async function ensureSubjectCollected(subjectId, config) {
        if (state.collection) {
            return true;
        }
        if (!config.autoAddCollection) {
            return false;
        }
        await bangumiUpsertUserCollection(subjectId, { type: BANGUMI_COLLECTION_TYPE.DOING }, config.token);
        state.collection = { type: BANGUMI_COLLECTION_TYPE.DOING };
        const cacheKey = `${subjectId}:${getBangumiUserKey(config.user)}`;
        const cached = state.subjectCache.get(cacheKey);
        if (cached) {
            cached.collection = state.collection;
        }
        return true;
    }

    async function maybeAutoCompleteSubject(config) {
        if (!config.autoCompleteSubject || !state.subject || !state.collection) {
            return;
        }
        if (state.collection.type !== BANGUMI_COLLECTION_TYPE.DOING
            && state.collection.type !== BANGUMI_COLLECTION_TYPE.WISH) {
            return;
        }
        const mainEpisodes = state.episodes.filter((item) => item?.episode?.type === BANGUMI_EPISODE_TYPE.MAIN);
        if (mainEpisodes.length === 0) {
            return;
        }
        const expectedTotal = Number(state.subject.total_episodes || state.subject.eps || 0);
        if (expectedTotal > 0 && mainEpisodes.length < expectedTotal) {
            return;
        }
        const allMainDone = mainEpisodes.every((item) => item.type === BANGUMI_EPISODE_COLLECTION_TYPE.DONE);
        if (!allMainDone) {
            return;
        }
        const payload = buildCollectionPayloadPreservingExisting(state.collection, BANGUMI_COLLECTION_TYPE.COLLECT);
        await bangumiUpsertUserCollection(state.subject.id, payload, config.token);
        state.collection = { ...state.collection, type: BANGUMI_COLLECTION_TYPE.COLLECT };
    }

    async function markEpisodeStatus(episodeItem, nextType, { isAuto = false, showToast = true } = {}) {
        const config = getBangumiConfig();
        const context = state.context || readCurrentAnimeContext();
        const subject = state.subject;
        const subjectName = subject?.name_cn || subject?.name || context.title;

        if (!config.loggedIn || config.tokenInvalid) {
            if (!isAuto && showToast) {
                showFloatingMessage('請先在設定中登入 Bangumi', 2500);
            }
            return false;
        }

        if (!subject || !episodeItem?.episode?.id) {
            if (context.sn) {
                recordBangumiWatchHistory({
                    sn: context.sn,
                    acgSn: context.acgSn,
                    animeKey: context.animeKey,
                    title: context.title,
                    episodeLabel: context.episodeLabel,
                    bgmSubjectId: subject?.id ?? null,
                    bgmSubjectName: subjectName,
                    bgmEpisodeId: null,
                    syncStatus: 'unmatched',
                    lastError: subject ? '找不到對應集數' : '未配對條目'
                });
            }
            return false;
        }

        // Skip redundant Bangumi write when auto-syncing an episode already marked DONE
        if (isAuto
            && nextType === BANGUMI_EPISODE_COLLECTION_TYPE.DONE
            && episodeItem.type === BANGUMI_EPISODE_COLLECTION_TYPE.DONE) {
            if (context.sn) {
                state.syncedSns.add(context.sn);
                recordBangumiWatchHistory({
                    sn: context.sn,
                    acgSn: context.acgSn,
                    animeKey: context.animeKey,
                    title: context.title,
                    episodeLabel: context.episodeLabel,
                    bgmSubjectId: subject.id,
                    bgmSubjectName: subjectName,
                    bgmEpisodeId: episodeItem.episode.id,
                    syncStatus: 'synced',
                    lastError: ''
                });
            }
            return true;
        }

        const episodeId = episodeItem.episode.id;
        try {
            if (!state.collection) {
                const collected = await ensureSubjectCollected(subject.id, config);
                if (!collected) {
                    if (showToast) {
                        showFloatingMessage('請先將此條目加入 Bangumi 收藏後再標記集數', 3000);
                    }
                    return false;
                }
            }

            try {
                await bangumiUpdateEpisodeCollection(episodeId, nextType, config.token);
            } catch (error) {
                // If the user removed the subject on Bangumi in another tab, re-add once if allowed
                if (error instanceof BangumiApiError && error.status === 400 && config.autoAddCollection) {
                    state.collection = null;
                    await ensureSubjectCollected(subject.id, config);
                    await bangumiUpdateEpisodeCollection(episodeId, nextType, config.token);
                } else {
                    throw error;
                }
            }

            episodeItem.type = nextType;
            if (context.sn && state.matchedEpisode?.episode?.id === episodeId) {
                if (nextType === BANGUMI_EPISODE_COLLECTION_TYPE.DONE) {
                    state.syncedSns.add(context.sn);
                } else {
                    state.syncedSns.delete(context.sn);
                }
            }

            if (nextType === BANGUMI_EPISODE_COLLECTION_TYPE.DONE) {
                await maybeAutoCompleteSubject(config);
            }

            if (context.sn && state.matchedEpisode?.episode?.id === episodeId) {
                recordBangumiWatchHistory({
                    sn: context.sn,
                    acgSn: context.acgSn,
                    animeKey: context.animeKey,
                    title: context.title,
                    episodeLabel: context.episodeLabel,
                    bgmSubjectId: subject.id,
                    bgmSubjectName: subjectName,
                    bgmEpisodeId: episodeId,
                    syncStatus: nextType === BANGUMI_EPISODE_COLLECTION_TYPE.DONE ? 'synced' : 'local',
                    lastError: ''
                });
            }

            if (showToast) {
                const epSort = episodeItem.episode.sort ?? context.episodeLabel;
                const actionText = nextType === BANGUMI_EPISODE_COLLECTION_TYPE.DONE
                    ? '看過'
                    : nextType === BANGUMI_EPISODE_COLLECTION_TYPE.DROPPED
                        ? '拋棄'
                        : '未看';
                showFloatingMessage(`Bangumi：已將《${subjectName}》#${epSort} 標記為${actionText}`, 2600);
            }
            notify();
            return true;
        } catch (error) {
            if (error instanceof BangumiApiError && error.status === 401) {
                markTokenInvalid();
            } else if (showToast) {
                showFloatingMessage(`Bangumi 同步失敗：${error.message || '未知錯誤'}`, 3200);
            }
            if (context.sn) {
                recordBangumiWatchHistory({
                    sn: context.sn,
                    acgSn: context.acgSn,
                    animeKey: context.animeKey,
                    title: context.title,
                    episodeLabel: context.episodeLabel,
                    bgmSubjectId: subject.id,
                    bgmSubjectName: subjectName,
                    bgmEpisodeId: episodeId,
                    syncStatus: 'pending',
                    lastError: error.message || '同步失敗'
                });
            }
            notify();
            return false;
        }
    }

    async function markUpToEpisode(targetEpisodeItem) {
        const config = getBangumiConfig();
        const subject = state.subject;
        if (!config.loggedIn || config.tokenInvalid || !subject || !targetEpisodeItem?.episode) {
            return false;
        }
        const targetSort = Number(targetEpisodeItem.episode.sort);
        const candidates = state.episodes.filter((item) => (
            item?.episode?.type === targetEpisodeItem.episode.type
            && Number(item.episode.sort) <= targetSort
            && item.type !== BANGUMI_EPISODE_COLLECTION_TYPE.DONE
        ));
        if (candidates.length === 0) {
            showFloatingMessage('截至此集的所有集數都已標記看過', 2000);
            return true;
        }

        try {
            if (!state.collection) {
                const collected = await ensureSubjectCollected(subject.id, config);
                if (!collected) {
                    showFloatingMessage('請先將此條目加入收藏再批次標記', 2600);
                    return false;
                }
            }
            const ids = candidates.map((item) => item.episode.id);
            await bangumiBatchUpdateEpisodeCollections(subject.id, ids, BANGUMI_EPISODE_COLLECTION_TYPE.DONE, config.token);
            candidates.forEach((item) => {
                item.type = BANGUMI_EPISODE_COLLECTION_TYPE.DONE;
            });
            if (state.context?.sn && state.matchedEpisode?.type === BANGUMI_EPISODE_COLLECTION_TYPE.DONE) {
                state.syncedSns.add(state.context.sn);
            }
            await maybeAutoCompleteSubject(config);
            const subjectName = subject.name_cn || subject.name;
            showFloatingMessage(`Bangumi：已將《${subjectName}》共 ${ids.length} 集標記為看過`, 2600);
            notify();
            return true;
        } catch (error) {
            if (error instanceof BangumiApiError && error.status === 401) {
                markTokenInvalid();
            } else {
                showFloatingMessage(`批次標記失敗：${error.message || '未知錯誤'}`, 3000);
            }
            return false;
        }
    }

    async function updateCollectionStatus(nextType) {
        const config = getBangumiConfig();
        const subject = state.subject;
        if (!config.loggedIn || config.tokenInvalid || !subject) {
            return false;
        }
        try {
            const payload = buildCollectionPayloadPreservingExisting(state.collection, nextType);
            await bangumiUpsertUserCollection(subject.id, payload, config.token);
            state.collection = { ...(state.collection || {}), type: nextType };
            const cacheKey = `${subject.id}:${getBangumiUserKey(config.user)}`;
            const cached = state.subjectCache.get(cacheKey);
            if (cached) {
                cached.collection = state.collection;
            }
            showFloatingMessage(`Bangumi：收藏狀態已更新為「${BANGUMI_COLLECTION_LABELS[nextType] || nextType}」`, 2200);
            notify();
            return true;
        } catch (error) {
            if (error instanceof BangumiApiError && error.status === 401) {
                markTokenInvalid();
            } else {
                showFloatingMessage(`更新收藏狀態失敗：${error.message || '未知錯誤'}`, 3000);
            }
            return false;
        }
    }

    async function bindManualSubject(subjectId, offset = 0) {
        const context = state.context || readCurrentAnimeContext();
        const parsedId = parseBangumiSubjectIdInput(subjectId);
        if (!parsedId) {
            throw new Error('請輸入有效的 Bangumi 條目 ID 或網址');
        }
        const safeOffset = Number.isFinite(Number(offset)) ? Math.trunc(Number(offset)) : 0;
        const config = getBangumiConfig();
        const bundle = await loadSubjectBundle(parsedId, config, { forceReload: true });
        if (context.animeKey) {
            saveBangumiSubjectMapping(context.animeKey, {
                subjectId: parsedId,
                offset: safeOffset,
                title: bundle.subject?.name_cn || bundle.subject?.name || context.title,
                manual: true
            });
        }
        state.subject = bundle.subject;
        state.collection = bundle.collection;
        state.episodes = bundle.episodes;
        state.offset = safeOffset;
        state.matchedEpisode = matchBangumiEpisode(bundle.episodes, context, safeOffset);
        notify();
        window.dispatchEvent(new CustomEvent(BANGUMI_MAPPING_CHANGED_EVENT, { detail: { source: 'sync' } }));
    }

    async function clearManualSubject() {
        const context = state.context || readCurrentAnimeContext();
        if (context.animeKey) {
            saveBangumiSubjectMapping(context.animeKey, null);
        }
        state.subjectCache.clear();
        await refreshCurrentEpisode({ forceReloadSubject: true });
        window.dispatchEvent(new CustomEvent(BANGUMI_MAPPING_CHANGED_EVENT, { detail: { source: 'sync' } }));
    }

    async function handlePlaybackProgress(video, { forceEnded = false } = {}) {
        const config = getBangumiConfig();
        if (!config.loggedIn || config.tokenInvalid || config.syncMode !== 'auto') {
            return;
        }
        const sn = getCurrentVideoSn();
        if (!sn || state.syncedSns.has(sn) || state.syncingSn === sn) {
            return;
        }
        if (state.loading) {
            return;
        }
        if (state.context?.sn !== sn) {
            await refreshCurrentEpisode();
            return;
        }

        const ready = forceEnded
            ? (!isPlayerPlayingAd() && hasPlayerStarted() && Number.isFinite(video.duration) && video.duration >= BANGUMI_MIN_VIDEO_DURATION)
            : shouldTriggerAutoSync({
                currentTime: video.currentTime,
                duration: video.duration,
                isAdPlaying: isPlayerPlayingAd(),
                hasStarted: hasPlayerStarted(),
                thresholdPercent: config.autoThreshold,
                alreadySynced: state.syncedSns.has(sn)
            });

        if (!ready) {
            return;
        }

        state.syncingSn = sn;
        try {
            if (!state.matchedEpisode) {
                // Record unmatched watch locally once per sn without spamming API
                state.syncedSns.add(sn);
                await markEpisodeStatus(null, BANGUMI_EPISODE_COLLECTION_TYPE.DONE, { isAuto: true, showToast: false });
                return;
            }
            await markEpisodeStatus(state.matchedEpisode, BANGUMI_EPISODE_COLLECTION_TYPE.DONE, {
                isAuto: true,
                showToast: true
            });
        } finally {
            if (state.syncingSn === sn) {
                state.syncingSn = null;
            }
        }
    }

    function attachVideoWatchers() {
        waitForElement(EPISODE_POSTER_VIDEO_SELECTOR, PLAYER_TOOLBAR_WAIT_TIMEOUT).then((video) => {
            if (!video) {
                return;
            }
            let lastCheckAt = 0;
            video.addEventListener('timeupdate', () => {
                const now = Date.now();
                if (now - lastCheckAt < BANGUMI_TIMEUPDATE_THROTTLE_MS) {
                    return;
                }
                lastCheckAt = now;
                handlePlaybackProgress(video);
            });
            video.addEventListener('ended', () => {
                handlePlaybackProgress(video, { forceEnded: true });
            });
        });

        let lastSn = getCurrentVideoSn();
        let lastTitle = document.querySelector('.anime_name h1')?.textContent?.trim() || '';
        const checkEpisodeChange = () => {
            const currentSn = getCurrentVideoSn();
            const currentTitle = document.querySelector('.anime_name h1')?.textContent?.trim() || '';
            if (currentSn && (currentSn !== lastSn || (currentTitle && currentTitle !== lastTitle))) {
                lastSn = currentSn;
                lastTitle = currentTitle;
                refreshCurrentEpisode();
            }
        };

        waitForElement('.anime_name h1', PLAYER_TOOLBAR_WAIT_TIMEOUT).then((heading) => {
            if (heading) {
                lastTitle = heading.textContent?.trim() || '';
                const observer = new MutationObserver(checkEpisodeChange);
                observer.observe(heading, { childList: true, characterData: true, subtree: true });
            }
            refreshCurrentEpisode();
        });

        window.addEventListener('popstate', checkEpisodeChange);
        window.addEventListener(BANGUMI_CONFIG_CHANGED_EVENT, () => {
            state.subjectCache.clear();
            refreshCurrentEpisode({ forceReloadSubject: true });
        });
        window.addEventListener(BANGUMI_MAPPING_CHANGED_EVENT, (event) => {
            if (event?.detail?.source === 'sync') {
                return;
            }
            state.subjectCache.clear();
            refreshCurrentEpisode({ forceReloadSubject: true });
        });
    }

    return {
        getSnapshot() {
            const config = getBangumiConfig();
            return {
                ...state,
                ...config,
                episodeLabel: state.context?.episodeLabel || ''
            };
        },
        subscribe(listener) {
            state.listeners.add(listener);
            listener(this.getSnapshot());
            return () => state.listeners.delete(listener);
        },
        refreshCurrentEpisode,
        markEpisodeStatus,
        markUpToEpisode,
        updateCollectionStatus,
        bindManualSubject,
        clearManualSubject,
        start() {
            attachVideoWatchers();
        }
    };
}

/**
 * Initialize Bangumi watch-progress tracking on animeVideo.php.
 * @param {Object} DEFAULT_SETTINGS
 **/
function initializeBangumiSync(DEFAULT_SETTINGS) {
    if (!GM_getValue('enableBangumiSync', DEFAULT_SETTINGS.enableBangumiSync)) {
        return null;
    }
    if (window.location?.pathname !== '/animeVideo.php') {
        return null;
    }
    if (!activeBangumiController) {
        activeBangumiController = createBangumiSyncController();
        activeBangumiController.start();
    }
    return activeBangumiController;
}

/**
 * Create the Bangumi status button for the player toolbar (only when enabled on animeVideo.php).
 * @param {Object} DEFAULT_SETTINGS
 * @returns {HTMLButtonElement|null}
 **/
function createBangumiToolbarButton(DEFAULT_SETTINGS) {
    const controller = initializeBangumiSync(DEFAULT_SETTINGS);
    if (!controller) {
        return null;
    }

    const button = createToolbarToggle('BGM: 載入中…', 'bookmarks', 'Bangumi 觀看進度同步');
    const textEl = button.querySelector('span');

    controller.subscribe((snapshot) => {
        const view = getBangumiToolbarButtonState(snapshot);
        if (textEl) {
            textEl.textContent = view.label;
        }
        button.title = view.title;
        setToolbarToggleState(button, view.active);
    });

    button.addEventListener('click', () => {
        const snapshot = controller.getSnapshot();
        if (!snapshot.loggedIn || snapshot.tokenInvalid) {
            openBangumiSettingsDialog(DEFAULT_SETTINGS);
            return;
        }
        openBangumiEpisodeDialog(controller, DEFAULT_SETTINGS);
    });

    return button;
}

function formatWatchTime(timestamp) {
    const date = new Date(Number(timestamp || 0));
    if (Number.isNaN(date.getTime())) {
        return '';
    }
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatSyncStatusLabel(status) {
    switch (status) {
        case 'synced':
            return '已同步';
        case 'pending':
            return '待重試';
        case 'unmatched':
            return '未配對';
        default:
            return '僅本機';
    }
}

async function retryPendingWatchHistory() {
    const config = getBangumiConfig();
    if (!config.loggedIn || config.tokenInvalid) {
        showFloatingMessage('請先登入有效的 Bangumi Token', 2500);
        return { retried: 0, succeeded: 0 };
    }
    const history = getBangumiWatchHistory();
    const pending = history.filter((item) => item.syncStatus === 'pending' && item.bgmSubjectId && item.bgmEpisodeId);
    if (pending.length === 0) {
        showFloatingMessage('沒有待重試的紀錄', 2000);
        return { retried: 0, succeeded: 0 };
    }

    let succeeded = 0;
    const userKey = getBangumiUserKey(config.user);
    for (const item of pending) {
        try {
            if (config.autoAddCollection) {
                const col = await bangumiGetUserCollection(userKey, item.bgmSubjectId, config.token);
                if (!col) {
                    await bangumiUpsertUserCollection(item.bgmSubjectId, { type: BANGUMI_COLLECTION_TYPE.DOING }, config.token);
                }
            }
            await bangumiUpdateEpisodeCollection(item.bgmEpisodeId, BANGUMI_EPISODE_COLLECTION_TYPE.DONE, config.token);
            recordBangumiWatchHistory({
                ...item,
                syncStatus: 'synced',
                lastError: ''
            });
            succeeded += 1;
        } catch (error) {
            if (error instanceof BangumiApiError && error.status === 401) {
                GM_setValue(BANGUMI_STORAGE_KEYS.TOKEN_INVALID, true);
                window.dispatchEvent(new Event(BANGUMI_CONFIG_CHANGED_EVENT));
                showFloatingMessage('Bangumi Token 已失效，請重新輸入', 3200);
                break;
            }
            recordBangumiWatchHistory({
                ...item,
                syncStatus: 'pending',
                lastError: error.message || '同步失敗'
            });
        }
    }

    showFloatingMessage(`重試完成：成功 ${succeeded} / ${pending.length} 筆`, 2600);
    return { retried: pending.length, succeeded };
}

function renderWatchHistorySection(container, { onUpdated } = {}) {
    container.replaceChildren();
    const history = getBangumiWatchHistory();

    const controls = document.createElement('div');
    controls.className = 'anigamerkit-bgm-row';

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'anigamerkit-bgm-btn';
    retryBtn.textContent = '重試未同步項目';
    retryBtn.addEventListener('click', async () => {
        retryBtn.disabled = true;
        try {
            await retryPendingWatchHistory();
            renderWatchHistorySection(container, { onUpdated });
            onUpdated?.();
        } finally {
            retryBtn.disabled = false;
        }
    });

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'anigamerkit-bgm-btn is-secondary';
    exportBtn.textContent = '匯出 JSON';
    exportBtn.addEventListener('click', () => {
        const safeExport = getBangumiWatchHistory().map((item) => ({
            sn: item.sn,
            acgSn: item.acgSn,
            title: item.title,
            episodeLabel: item.episodeLabel,
            watchedAt: item.watchedAt,
            bgmSubjectId: item.bgmSubjectId,
            bgmSubjectName: item.bgmSubjectName,
            bgmEpisodeId: item.bgmEpisodeId,
            syncStatus: item.syncStatus
        }));
        const blob = new Blob([JSON.stringify(safeExport, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `anigamerkit-bangumi-history-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'anigamerkit-bgm-btn is-danger';
    clearBtn.textContent = '清空本機歷史';
    clearBtn.addEventListener('click', () => {
        GM_setValue(BANGUMI_STORAGE_KEYS.WATCH_HISTORY, []);
        renderWatchHistorySection(container, { onUpdated });
        showFloatingMessage('已清空本機觀看歷史', 2000);
    });

    controls.append(retryBtn, exportBtn, clearBtn);
    container.appendChild(controls);

    if (history.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'anigamerkit-bgm-muted';
        empty.textContent = '目前尚無本機觀看紀錄。';
        container.appendChild(empty);
        return;
    }

    const list = document.createElement('div');
    list.className = 'anigamerkit-bgm-history-list';

    history.slice(0, 100).forEach((item) => {
        const row = document.createElement('div');
        row.className = 'anigamerkit-bgm-history-item';

        const info = document.createElement('div');
        info.className = 'anigamerkit-bgm-history-info';

        const titleLink = document.createElement('a');
        titleLink.className = 'anigamerkit-bgm-link';
        titleLink.href = `/animeVideo.php?sn=${encodeURIComponent(item.sn || '')}`;
        titleLink.textContent = item.episodeLabel
            ? `${item.title || '未知作品'} [${item.episodeLabel}]`
            : (item.title || '未知作品');

        const meta = document.createElement('div');
        meta.className = 'anigamerkit-bgm-muted';
        meta.textContent = [
            formatWatchTime(item.watchedAt),
            item.bgmSubjectName ? `BGM: ${item.bgmSubjectName}` : '',
            item.lastError || ''
        ].filter(Boolean).join(' · ');

        info.append(titleLink, meta);

        const badge = document.createElement('span');
        badge.className = `anigamerkit-bgm-badge is-${item.syncStatus || 'local'}`;
        badge.textContent = formatSyncStatusLabel(item.syncStatus);

        row.append(info, badge);
        list.appendChild(row);
    });

    container.appendChild(list);
}

/**
 * Open the Bangumi account & sync settings dialog (accessible from the main settings panel).
 * @param {Object} DEFAULT_SETTINGS
 **/
function openBangumiSettingsDialog(DEFAULT_SETTINGS) {
    document.querySelector('.anigamerkit-bgm-dialog')?.remove();

    const dialog = document.createElement('dialog');
    dialog.className = 'anigamerkit-bgm-dialog';
    dialog.classList.toggle('is-dark', isCookieFlagEnabled(getCookie('ANIME_dark_theme')));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.appendChild(dialog);

    const render = () => {
        const config = getBangumiConfig();
        const dataIndex = getCachedBangumiDataIndex();

        const title = document.createElement('h3');
        title.className = 'anigamerkit-bgm-title';
        title.textContent = 'Bangumi 觀看進度同步設定';

        // Account section
        const accountBox = document.createElement('div');
        accountBox.className = 'anigamerkit-bgm-card';

        const accountHeader = document.createElement('div');
        accountHeader.className = 'anigamerkit-bgm-section-title';
        accountHeader.textContent = '帳號連線（Personal Access Token）';
        accountBox.appendChild(accountHeader);

        const statusLine = document.createElement('p');
        statusLine.className = 'anigamerkit-bgm-status';
        if (config.loggedIn && !config.tokenInvalid) {
            const label = config.user.username
                ? `${config.user.nickname || config.user.username} (@${config.user.username})`
                : `${config.user.nickname || ''} (#${config.user.id})`;
            statusLine.textContent = `已連線：${label}`;
            statusLine.classList.add('is-ok');
        } else if (config.tokenInvalid) {
            statusLine.textContent = '目前 Token 已失效或過期，請重新產生並驗證。';
            statusLine.classList.add('is-error');
        } else {
            statusLine.textContent = '尚未登入。請至 Bangumi 產生 Personal Access Token 後貼於下方。';
        }
        accountBox.appendChild(statusLine);

        const tokenRow = document.createElement('div');
        tokenRow.className = 'anigamerkit-bgm-row';

        const tokenInput = document.createElement('input');
        tokenInput.type = 'password';
        tokenInput.className = 'anigamerkit-bgm-input is-grow';
        tokenInput.placeholder = config.loggedIn ? '已儲存 Token（輸入新 Token 可覆蓋）' : '貼上 Personal Access Token';
        tokenInput.autocomplete = 'off';
        tokenInput.spellcheck = false;

        const revealBtn = document.createElement('button');
        revealBtn.type = 'button';
        revealBtn.className = 'anigamerkit-bgm-btn is-secondary';
        revealBtn.textContent = '顯示';
        revealBtn.addEventListener('click', () => {
            const hidden = tokenInput.type === 'password';
            tokenInput.type = hidden ? 'text' : 'password';
            revealBtn.textContent = hidden ? '隱藏' : '顯示';
        });

        const verifyBtn = document.createElement('button');
        verifyBtn.type = 'button';
        verifyBtn.className = 'anigamerkit-bgm-btn';
        verifyBtn.textContent = '驗證連線';
        verifyBtn.addEventListener('click', async () => {
            const candidateToken = tokenInput.value.trim() || config.token;
            if (!candidateToken) {
                statusLine.textContent = '請先輸入 Personal Access Token';
                statusLine.className = 'anigamerkit-bgm-status is-error';
                return;
            }
            verifyBtn.disabled = true;
            verifyBtn.textContent = '驗證中…';
            try {
                const me = await bangumiGetMe(candidateToken);
                GM_setValue(BANGUMI_STORAGE_KEYS.TOKEN, candidateToken);
                GM_setValue(BANGUMI_STORAGE_KEYS.USER, {
                    id: me.id,
                    username: me.username || '',
                    nickname: me.nickname || '',
                    avatar: me.avatar?.medium || me.avatar?.small || ''
                });
                GM_setValue(BANGUMI_STORAGE_KEYS.TOKEN_INVALID, false);
                window.dispatchEvent(new Event(BANGUMI_CONFIG_CHANGED_EVENT));
                showFloatingMessage(`Bangumi 連線成功：${me.nickname || me.username}`, 2500);
                render();
            } catch (error) {
                statusLine.textContent = `驗證失敗：${error.message || '請確認 Token 是否有效'}`;
                statusLine.className = 'anigamerkit-bgm-status is-error';
            } finally {
                verifyBtn.disabled = false;
                verifyBtn.textContent = '驗證連線';
            }
        });

        tokenRow.append(tokenInput, revealBtn, verifyBtn);
        accountBox.appendChild(tokenRow);

        const accountActions = document.createElement('div');
        accountActions.className = 'anigamerkit-bgm-row';

        const tokenHelpLink = document.createElement('a');
        tokenHelpLink.className = 'anigamerkit-bgm-pill-link';
        tokenHelpLink.href = BANGUMI_TOKEN_PAGE_URL;
        tokenHelpLink.target = '_blank';
        tokenHelpLink.rel = 'noopener noreferrer';
        tokenHelpLink.textContent = '前往取得 Access Token ↗';
        accountActions.appendChild(tokenHelpLink);

        if (config.token) {
            const logoutBtn = document.createElement('button');
            logoutBtn.type = 'button';
            logoutBtn.className = 'anigamerkit-bgm-btn is-danger';
            logoutBtn.textContent = '登出並清除 Token';
            logoutBtn.addEventListener('click', () => {
                GM_setValue(BANGUMI_STORAGE_KEYS.TOKEN, '');
                GM_setValue(BANGUMI_STORAGE_KEYS.USER, null);
                GM_setValue(BANGUMI_STORAGE_KEYS.TOKEN_INVALID, false);
                window.dispatchEvent(new Event(BANGUMI_CONFIG_CHANGED_EVENT));
                showFloatingMessage('已清除 Bangumi 登入憑證', 2200);
                render();
            });
            accountActions.appendChild(logoutBtn);
        }
        accountBox.appendChild(accountActions);

        // Sync preferences section
        const prefsBox = document.createElement('div');
        prefsBox.className = 'anigamerkit-bgm-card';

        const prefsHeader = document.createElement('div');
        prefsHeader.className = 'anigamerkit-bgm-section-title';
        prefsHeader.textContent = '同步選項';
        prefsBox.appendChild(prefsHeader);

        const modeRow = document.createElement('label');
        modeRow.className = 'anigamerkit-bgm-field';
        const modeLabel = document.createElement('span');
        modeLabel.textContent = '同步方式';
        const modeSelect = document.createElement('select');
        modeSelect.className = 'anigamerkit-bgm-select';
        [
            ['auto', '自動同步（看達進度門檻自動標記）'],
            ['manual', '僅手動標記（透過工具列按鈕操作）']
        ].forEach(([val, text]) => {
            const opt = document.createElement('option');
            opt.value = val;
            opt.textContent = text;
            opt.selected = config.syncMode === val;
            modeSelect.appendChild(opt);
        });
        modeRow.append(modeLabel, modeSelect);

        const thresholdRow = document.createElement('label');
        thresholdRow.className = 'anigamerkit-bgm-field';
        const thresholdLabel = document.createElement('span');
        thresholdLabel.textContent = '自動同步進度門檻（% 或剩餘 ≤ 90 秒）';
        const thresholdInput = document.createElement('input');
        thresholdInput.type = 'number';
        thresholdInput.min = '10';
        thresholdInput.max = '100';
        thresholdInput.step = '1';
        thresholdInput.className = 'anigamerkit-bgm-input is-short';
        thresholdInput.value = String(config.autoThreshold);
        thresholdRow.append(thresholdLabel, thresholdInput);

        const autoAddLabel = document.createElement('label');
        autoAddLabel.className = 'anigamerkit-bgm-check';
        const autoAddCheckbox = document.createElement('input');
        autoAddCheckbox.type = 'checkbox';
        autoAddCheckbox.checked = config.autoAddCollection;
        autoAddLabel.append(autoAddCheckbox, document.createTextNode('未收藏條目時，同步前自動加入「在看」'));

        const autoCompleteLabel = document.createElement('label');
        autoCompleteLabel.className = 'anigamerkit-bgm-check';
        const autoCompleteCheckbox = document.createElement('input');
        autoCompleteCheckbox.type = 'checkbox';
        autoCompleteCheckbox.checked = config.autoCompleteSubject;
        autoCompleteLabel.append(autoCompleteCheckbox, document.createTextNode('所有本篇集數看完後，自動將條目標記為「看過」'));

        prefsBox.append(modeRow, thresholdRow, autoAddLabel, autoCompleteLabel);

        // bangumi-data status section
        const dataBox = document.createElement('div');
        dataBox.className = 'anigamerkit-bgm-card';
        const dataRow = document.createElement('div');
        dataRow.className = 'anigamerkit-bgm-row is-space-between';

        const dataInfo = document.createElement('div');
        dataInfo.className = 'anigamerkit-bgm-muted';
        dataInfo.textContent = dataIndex
            ? `bangumi-data 對照表：${dataIndex.gamerCount} 部動畫瘋對應（更新於 ${formatWatchTime(dataIndex.fetchedAt)}）`
            : 'bangumi-data 對照表：尚未下載（將於播放時自動載入）';

        const refreshDataBtn = document.createElement('button');
        refreshDataBtn.type = 'button';
        refreshDataBtn.className = 'anigamerkit-bgm-btn is-secondary';
        refreshDataBtn.textContent = '立即更新對照表';
        refreshDataBtn.addEventListener('click', async () => {
            refreshDataBtn.disabled = true;
            refreshDataBtn.textContent = '更新中…';
            const fresh = await loadBangumiDataIndex({ forceRefresh: true });
            refreshDataBtn.disabled = false;
            refreshDataBtn.textContent = '立即更新對照表';
            if (fresh) {
                showFloatingMessage(`已更新 bangumi-data（${fresh.gamerCount} 部動畫瘋對應）`, 2400);
                render();
            } else {
                showFloatingMessage('更新 bangumi-data 失敗，請稍後再試', 2600);
            }
        });

        dataRow.append(dataInfo, refreshDataBtn);
        dataBox.appendChild(dataRow);

        // Collapsible watch history preview
        const historyDetails = document.createElement('details');
        historyDetails.className = 'anigamerkit-bgm-card';
        const historySummary = document.createElement('summary');
        historySummary.className = 'anigamerkit-bgm-section-title';
        historySummary.textContent = `本機觀看歷史（${getBangumiWatchHistory().length} 筆）`;
        const historyBody = document.createElement('div');
        historyBody.className = 'anigamerkit-bgm-history-wrap';
        renderWatchHistorySection(historyBody);
        historyDetails.append(historySummary, historyBody);

        // Footer buttons
        const actions = document.createElement('div');
        actions.className = 'anigamerkit-bgm-actions';

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'anigamerkit-bgm-btn';
        saveBtn.textContent = '儲存設定';
        saveBtn.addEventListener('click', () => {
            const parsedThreshold = Number(thresholdInput.value);
            const safeThreshold = Number.isInteger(parsedThreshold) && parsedThreshold >= 10 && parsedThreshold <= 100
                ? parsedThreshold
                : config.autoThreshold;
            GM_setValue(BANGUMI_STORAGE_KEYS.SYNC_MODE, modeSelect.value === 'manual' ? 'manual' : 'auto');
            GM_setValue(BANGUMI_STORAGE_KEYS.AUTO_THRESHOLD, safeThreshold);
            GM_setValue(BANGUMI_STORAGE_KEYS.AUTO_ADD_COLLECTION, autoAddCheckbox.checked);
            GM_setValue(BANGUMI_STORAGE_KEYS.AUTO_COMPLETE_SUBJECT, autoCompleteCheckbox.checked);
            window.dispatchEvent(new Event(BANGUMI_CONFIG_CHANGED_EVENT));
            showFloatingMessage('已儲存 Bangumi 同步設定', 2200);
            dialog.close();
        });

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'anigamerkit-bgm-btn is-secondary';
        closeBtn.textContent = '關閉';
        closeBtn.addEventListener('click', () => dialog.close());

        actions.append(closeBtn, saveBtn);
        dialog.replaceChildren(title, accountBox, prefsBox, dataBox, historyDetails, actions);
    };

    render();
    dialog.showModal();
}

/**
 * Open the video-page Bangumi dialog (episode sync, manual subject binding, watch history).
 * @param {Object} controller
 * @param {Object} DEFAULT_SETTINGS
 **/
function openBangumiEpisodeDialog(controller, DEFAULT_SETTINGS) {
    document.querySelector('.anigamerkit-bgm-dialog')?.remove();

    const dialog = document.createElement('dialog');
    dialog.className = 'anigamerkit-bgm-dialog';
    dialog.classList.toggle('is-dark', isCookieFlagEnabled(getCookie('ANIME_dark_theme')));

    let activeTab = 'episode';
    let unsubscribe = null;
    dialog.addEventListener('close', () => {
        unsubscribe?.();
        dialog.remove();
    });
    document.body.appendChild(dialog);

    const renderDialog = (snapshot) => {
        const title = document.createElement('h3');
        title.className = 'anigamerkit-bgm-title';
        title.textContent = 'Bangumi 觀看進度';

        const tabs = document.createElement('div');
        tabs.className = 'anigamerkit-bgm-tabs';
        [
            ['episode', '本集同步'],
            ['mapping', '更換條目'],
            ['history', '觀看歷史']
        ].forEach(([tabId, label]) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'anigamerkit-bgm-tab';
            btn.classList.toggle('is-active', activeTab === tabId);
            btn.textContent = label;
            btn.addEventListener('click', () => {
                activeTab = tabId;
                renderDialog(controller.getSnapshot());
            });
            tabs.appendChild(btn);
        });

        const body = document.createElement('div');
        body.className = 'anigamerkit-bgm-body';

        if (activeTab === 'episode') {
            renderEpisodeTab(body, snapshot, controller);
        } else if (activeTab === 'mapping') {
            renderMappingTab(body, snapshot, controller, () => {
                activeTab = 'episode';
                renderDialog(controller.getSnapshot());
            });
        } else {
            renderWatchHistorySection(body, {
                onUpdated: () => renderDialog(controller.getSnapshot())
            });
        }

        const actions = document.createElement('div');
        actions.className = 'anigamerkit-bgm-actions is-space-between';

        const settingsBtn = document.createElement('button');
        settingsBtn.type = 'button';
        settingsBtn.className = 'anigamerkit-bgm-btn is-secondary';
        settingsBtn.textContent = '帳號與同步設定';
        settingsBtn.addEventListener('click', () => {
            dialog.close();
            openBangumiSettingsDialog(DEFAULT_SETTINGS);
        });

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'anigamerkit-bgm-btn';
        closeBtn.textContent = '關閉';
        closeBtn.addEventListener('click', () => dialog.close());

        actions.append(settingsBtn, closeBtn);
        dialog.replaceChildren(title, tabs, body, actions);
    };

    unsubscribe = controller.subscribe((snapshot) => {
        if (activeTab !== 'mapping') {
            renderDialog(snapshot);
        }
    });
    dialog.showModal();
}

function getBangumiSubjectThumbUrl(subject, preferred = 'small') {
    const images = subject?.images;
    const candidates = preferred === 'medium'
        ? [images?.medium, images?.common, images?.small, images?.grid, images?.large, subject?.image]
        : [images?.small, images?.grid, images?.medium, images?.common, images?.large, subject?.image];
    for (const rawUrl of candidates) {
        const trimmed = String(rawUrl ?? '').trim();
        if (/^https?:\/\//i.test(trimmed)) {
            return trimmed.replace(/^http:\/\//i, 'https://');
        }
    }
    return null;
}

function createBangumiThumbElement(subject, { size = 'small' } = {}) {
    const createPlaceholder = () => {
        const placeholder = document.createElement('div');
        placeholder.className = `anigamerkit-bgm-thumb-placeholder is-${size}`;
        placeholder.setAttribute('aria-hidden', 'true');
        placeholder.textContent = 'BGM';
        return placeholder;
    };

    const url = getBangumiSubjectThumbUrl(subject, size === 'medium' ? 'medium' : 'small');
    if (!url) {
        return createPlaceholder();
    }

    const img = document.createElement('img');
    img.className = `anigamerkit-bgm-thumb is-${size}`;
    img.src = url;
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
        img.replaceWith(createPlaceholder());
    }, { once: true });
    return img;
}

function renderEpisodeTab(container, snapshot, controller) {
    const context = snapshot.context || readCurrentAnimeContext();

    if (!snapshot.subject) {
        const notice = document.createElement('p');
        notice.className = 'anigamerkit-bgm-muted';
        notice.textContent = `尚未配對到 Bangumi 條目（目前作品：${context.title || '未知'}）。請切換到「更換條目」手動搜尋或貼上網址。`;
        container.appendChild(notice);
        return;
    }

    const subject = snapshot.subject;
    const subjectCard = document.createElement('div');
    subjectCard.className = 'anigamerkit-bgm-card';

    const subjectHeader = document.createElement('div');
    subjectHeader.className = 'anigamerkit-bgm-subject-header';

    const subjectInfo = document.createElement('div');
    subjectInfo.className = 'anigamerkit-bgm-subject-info';

    const subjectLink = document.createElement('a');
    subjectLink.className = 'anigamerkit-bgm-link is-heading';
    subjectLink.href = `https://bgm.tv/subject/${Number(subject.id)}`;
    subjectLink.target = '_blank';
    subjectLink.rel = 'noopener noreferrer';
    subjectLink.textContent = `${subject.name_cn || subject.name} ↗`;

    const subName = document.createElement('div');
    subName.className = 'anigamerkit-bgm-muted';
    subName.textContent = [
        subject.name && subject.name !== subject.name_cn ? subject.name : '',
        `ID: ${subject.id}`,
        snapshot.offset ? `集數位移: ${snapshot.offset > 0 ? '+' : ''}${snapshot.offset}` : ''
    ].filter(Boolean).join(' · ');

    const colRow = document.createElement('label');
    colRow.className = 'anigamerkit-bgm-field';
    const colLabel = document.createElement('span');
    colLabel.textContent = '條目收藏狀態';
    const colSelect = document.createElement('select');
    colSelect.className = 'anigamerkit-bgm-select';

    const uncollectedOpt = document.createElement('option');
    uncollectedOpt.value = '';
    uncollectedOpt.textContent = '未收藏';
    uncollectedOpt.disabled = Boolean(snapshot.collection);
    uncollectedOpt.selected = !snapshot.collection;
    colSelect.appendChild(uncollectedOpt);

    Object.entries(BANGUMI_COLLECTION_LABELS).forEach(([typeVal, label]) => {
        const opt = document.createElement('option');
        opt.value = typeVal;
        opt.textContent = label;
        opt.selected = Number(snapshot.collection?.type) === Number(typeVal);
        colSelect.appendChild(opt);
    });
    colSelect.addEventListener('change', async () => {
        const nextType = Number(colSelect.value);
        if (nextType) {
            colSelect.disabled = true;
            await controller.updateCollectionStatus(nextType);
            colSelect.disabled = false;
        }
    });
    colRow.append(colLabel, colSelect);

    subjectInfo.append(subjectLink, subName, colRow);
    subjectHeader.append(createBangumiThumbElement(subject, { size: 'medium' }), subjectInfo);
    subjectCard.appendChild(subjectHeader);
    container.appendChild(subjectCard);

    // Current episode quick actions
    const currentCard = document.createElement('div');
    currentCard.className = 'anigamerkit-bgm-card';
    const currentHeader = document.createElement('div');
    currentHeader.className = 'anigamerkit-bgm-section-title';
    currentHeader.textContent = context.episodeLabel
        ? `目前播放：${context.title} [${context.episodeLabel}]`
        : `目前播放：${context.title || '未知'}`;
    currentCard.appendChild(currentHeader);

    if (snapshot.matchedEpisode) {
        const matched = snapshot.matchedEpisode;
        const isDone = matched.type === BANGUMI_EPISODE_COLLECTION_TYPE.DONE;
        const epTitle = matched.episode.name_cn || matched.episode.name || '';
        const epMeta = document.createElement('p');
        epMeta.className = 'anigamerkit-bgm-muted';
        epMeta.textContent = `對應集數：#${matched.episode.sort}${epTitle ? ` ${epTitle}` : ''}（${isDone ? '已看過' : '尚未看過'}）`;

        const quickRow = document.createElement('div');
        quickRow.className = 'anigamerkit-bgm-row';

        const toggleDoneBtn = document.createElement('button');
        toggleDoneBtn.type = 'button';
        toggleDoneBtn.className = 'anigamerkit-bgm-btn';
        toggleDoneBtn.textContent = isDone ? '取消已看' : '標記本集看過';
        toggleDoneBtn.addEventListener('click', () => {
            controller.markEpisodeStatus(
                matched,
                isDone ? BANGUMI_EPISODE_COLLECTION_TYPE.NOT_COLLECTED : BANGUMI_EPISODE_COLLECTION_TYPE.DONE
            );
        });

        const upToBtn = document.createElement('button');
        upToBtn.type = 'button';
        upToBtn.className = 'anigamerkit-bgm-btn is-secondary';
        upToBtn.textContent = '看到本集為止';
        upToBtn.addEventListener('click', () => controller.markUpToEpisode(matched));

        quickRow.append(toggleDoneBtn, upToBtn);
        currentCard.append(epMeta, quickRow);
    } else {
        const unmatchedNote = document.createElement('p');
        unmatchedNote.className = 'anigamerkit-bgm-muted';
        unmatchedNote.textContent = '無法自動對應本集（如 OVA／特別篇或集數編號不同），請直接點選下方集數格子標記，或至「更換條目」調整集數位移。';
        currentCard.appendChild(unmatchedNote);
    }
    container.appendChild(currentCard);

    // Episode grid
    const gridCard = document.createElement('div');
    gridCard.className = 'anigamerkit-bgm-card';
    const gridHeader = document.createElement('div');
    gridHeader.className = 'anigamerkit-bgm-section-title';
    gridHeader.textContent = '集數格子（點擊切換看過／未看）';
    gridCard.appendChild(gridHeader);

    const grid = document.createElement('div');
    grid.className = 'anigamerkit-bgm-ep-grid';
    const visibleEpisodes = snapshot.episodes.filter((item) => (
        item?.episode?.type === BANGUMI_EPISODE_TYPE.MAIN || item?.episode?.type === BANGUMI_EPISODE_TYPE.SP
    ));

    visibleEpisodes.forEach((item) => {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'anigamerkit-bgm-ep-cell';
        const isSp = item.episode.type === BANGUMI_EPISODE_TYPE.SP;
        const isDone = item.type === BANGUMI_EPISODE_COLLECTION_TYPE.DONE;
        const isCurrent = snapshot.matchedEpisode?.episode?.id === item.episode.id;
        cell.classList.toggle('is-done', isDone);
        cell.classList.toggle('is-current', isCurrent);
        cell.textContent = isSp ? `SP${item.episode.sort}` : String(item.episode.sort);
        cell.title = [
            isSp ? `SP ${item.episode.sort}` : `第 ${item.episode.sort} 集`,
            item.episode.name_cn || item.episode.name || '',
            isDone ? '（已看過）' : '（未看）'
        ].filter(Boolean).join(' ');
        cell.addEventListener('click', () => {
            controller.markEpisodeStatus(
                item,
                isDone ? BANGUMI_EPISODE_COLLECTION_TYPE.NOT_COLLECTED : BANGUMI_EPISODE_COLLECTION_TYPE.DONE
            );
        });
        grid.appendChild(cell);
    });

    gridCard.appendChild(grid);
    container.appendChild(gridCard);
}

function renderMappingTab(container, snapshot, controller, onBound) {
    const context = snapshot.context || readCurrentAnimeContext();

    // Direct subject URL/ID + offset binding
    const directCard = document.createElement('div');
    directCard.className = 'anigamerkit-bgm-card';
    const directHeader = document.createElement('div');
    directHeader.className = 'anigamerkit-bgm-section-title';
    directHeader.textContent = '手動指定條目與集數位移';

    const idRow = document.createElement('div');
    idRow.className = 'anigamerkit-bgm-row';

    const subjectInput = document.createElement('input');
    subjectInput.type = 'text';
    subjectInput.className = 'anigamerkit-bgm-input is-grow';
    subjectInput.placeholder = '輸入 Bangumi Subject ID 或網址（例：400602）';
    subjectInput.value = snapshot.subject?.id ? String(snapshot.subject.id) : '';

    const offsetInput = document.createElement('input');
    offsetInput.type = 'number';
    offsetInput.step = '1';
    offsetInput.className = 'anigamerkit-bgm-input is-short';
    offsetInput.placeholder = '位移';
    offsetInput.title = '集數位移（Bangumi 集數 = 動畫瘋集數 + 位移，例如 -12）';
    offsetInput.value = String(snapshot.offset || 0);

    const bindBtn = document.createElement('button');
    bindBtn.type = 'button';
    bindBtn.className = 'anigamerkit-bgm-btn';
    bindBtn.textContent = '套用綁定';

    const errorMsg = document.createElement('p');
    errorMsg.className = 'anigamerkit-bgm-status is-error';
    errorMsg.hidden = true;

    bindBtn.addEventListener('click', async () => {
        bindBtn.disabled = true;
        errorMsg.hidden = true;
        try {
            await controller.bindManualSubject(subjectInput.value, offsetInput.value);
            showFloatingMessage('已更新 Bangumi 條目配對', 2200);
            onBound();
        } catch (error) {
            errorMsg.textContent = error.message || '綁定失敗';
            errorMsg.hidden = false;
        } finally {
            bindBtn.disabled = false;
        }
    });

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'anigamerkit-bgm-btn is-secondary';
    resetBtn.textContent = '恢復自動配對';
    resetBtn.addEventListener('click', async () => {
        resetBtn.disabled = true;
        await controller.clearManualSubject();
        resetBtn.disabled = false;
        showFloatingMessage('已重設為自動配對', 2200);
        onBound();
    });

    idRow.append(subjectInput, offsetInput, bindBtn);
    const offsetHint = document.createElement('div');
    offsetHint.className = 'anigamerkit-bgm-muted';
    offsetHint.textContent = '提示：若動畫瘋將多季合併編號（如 13～24），而 Bangumi 分季為 1～12，請將位移設為 -12。';
    directCard.append(directHeader, idRow, offsetHint, errorMsg, resetBtn);
    container.appendChild(directCard);

    // Live Bangumi search
    const searchCard = document.createElement('div');
    searchCard.className = 'anigamerkit-bgm-card';
    const searchHeader = document.createElement('div');
    searchHeader.className = 'anigamerkit-bgm-section-title';
    searchHeader.textContent = '搜尋 Bangumi 動畫條目';

    const searchRow = document.createElement('div');
    searchRow.className = 'anigamerkit-bgm-row';
    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.className = 'anigamerkit-bgm-input is-grow';
    searchInput.value = context.title || '';
    searchInput.placeholder = '輸入動畫名稱搜尋（支援日文／簡體／繁體）';

    const searchBtn = document.createElement('button');
    searchBtn.type = 'button';
    searchBtn.className = 'anigamerkit-bgm-btn';
    searchBtn.textContent = '搜尋';

    const resultsBox = document.createElement('div');
    resultsBox.className = 'anigamerkit-bgm-search-results';

    const runSearch = async () => {
        const keyword = searchInput.value.trim();
        if (!keyword) {
            return;
        }
        searchBtn.disabled = true;
        resultsBox.textContent = '搜尋中…';
        try {
            const results = await bangumiSearchSubjects(keyword, { token: snapshot.token, limit: 8 });
            resultsBox.replaceChildren();
            if (results.length === 0) {
                const empty = document.createElement('p');
                empty.className = 'anigamerkit-bgm-muted';
                empty.textContent = '找不到相符的條目，可嘗試用日文原名或簡體片名搜尋。';
                resultsBox.appendChild(empty);
                return;
            }
            results.forEach((item) => {
                const option = document.createElement('button');
                option.type = 'button';
                option.className = 'anigamerkit-bgm-search-item';

                const info = document.createElement('div');
                info.className = 'anigamerkit-bgm-search-info';

                const mainTitle = document.createElement('div');
                mainTitle.className = 'anigamerkit-bgm-search-title';
                mainTitle.textContent = item.name_cn || item.name;

                const sub = document.createElement('div');
                sub.className = 'anigamerkit-bgm-muted';
                sub.textContent = [
                    item.name && item.name !== item.name_cn ? item.name : '',
                    item.date || '',
                    `ID: ${item.id}`
                ].filter(Boolean).join(' · ');

                info.append(mainTitle, sub);
                option.append(createBangumiThumbElement(item, { size: 'small' }), info);
                option.addEventListener('click', async () => {
                    option.disabled = true;
                    try {
                        await controller.bindManualSubject(item.id, offsetInput.value);
                        showFloatingMessage(`已綁定《${item.name_cn || item.name}》`, 2200);
                        onBound();
                    } catch (error) {
                        showFloatingMessage(`綁定失敗：${error.message || '未知錯誤'}`, 3000);
                        option.disabled = false;
                    }
                });
                resultsBox.appendChild(option);
            });
        } catch (error) {
            resultsBox.textContent = `搜尋失敗：${error.message || '未知錯誤'}`;
        } finally {
            searchBtn.disabled = false;
        }
    };

    searchBtn.addEventListener('click', runSearch);
    searchInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            runSearch();
        }
    });

    searchRow.append(searchInput, searchBtn);
    searchCard.append(searchHeader, searchRow, resultsBox);
    container.appendChild(searchCard);
}
