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
const BANGUMI_MAX_SEASON_CHAIN = 8;
const BANGUMI_MAX_BRIDGE_HOPS = 2;
const BANGUMI_PREQUEL_RELATIONS = new Set(['前传', '前傳']);
const BANGUMI_SEQUEL_RELATIONS = new Set(['续集', '續集']);
const BANGUMI_SERIES_PLATFORMS = new Set(['TV', 'WEB']);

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
 * Detect whether an AniGamer anime title explicitly mentions a season, cour, or part number.
 * @param {string} title
 * @returns {boolean}
 **/
function hasExplicitSeasonInTitle(title) {
    const text = String(title ?? '').normalize('NFKC').trim();
    if (!text) {
        return false;
    }
    if (/第\s*(?:\d+|[一二三四五六七八九十兩两]+)\s*(?:季|期|部|章|クール)/.test(text)) {
        return true;
    }
    if (/(?:最終|最终|完結|完结)\s*(?:季|期|部|篇|章)/.test(text)) {
        return true;
    }
    if (/(?:^|[\s：:·\-—–(（\[【])(?:後半|后半|後篇|后篇|下篇|下季|下半)(?:\s*$|[\s：:·\-—–)）\]】])/.test(text)) {
        return true;
    }
    if (/\b(?:season|part|cour)\s*[.\-]?\s*(?:\d+|i{2,3}|iv|v|vi|final)\b/i.test(text)) {
        return true;
    }
    if (/\b(?:2nd|3rd|[4-9]th|final)\s*(?:season|part|cour)\b/i.test(text)) {
        return true;
    }
    if (/(?:^|\s)S\d{1,2}(?:\s*$|[\s：:·\-—–(（\[【])/i.test(text)) {
        return true;
    }
    // Case-sensitive uppercase Roman numerals (II..VI) so lowercase words never false-match
    if (/(?:^|\s)(?:II|III|IV|V|VI)(?:\s*$|[\s：:·\-—–(（\[【])/.test(text)) {
        return true;
    }
    return false;
}

/**
 * Extract the sorted positive main episode numbers listed in AniGamer's `.season` section
 * containing the current video sn (falling back to all `.season` links when not scoped in a <ul>).
 * @param {Document} doc
 * @param {string|null} [currentSn]
 * @returns {number[]}
 **/
function readAniGamerSeasonEpisodeNumbers(doc, currentSn = null) {
    if (!doc?.querySelectorAll) {
        return [];
    }
    const allLinks = [...doc.querySelectorAll('.season a[data-ani-video-sn]')];
    if (allLinks.length === 0) {
        return [];
    }

    let scopedLinks = allLinks;
    if (currentSn !== null && currentSn !== undefined && String(currentSn)) {
        const snStr = String(currentSn);
        const activeLink = allLinks.find((link) => (
            (link.dataset?.aniVideoSn ?? link.getAttribute?.('data-ani-video-sn')) === snStr
        ));
        const activeList = activeLink?.closest?.('ul');
        if (activeList?.querySelectorAll) {
            const listLinks = [...activeList.querySelectorAll('a[data-ani-video-sn]')];
            if (listLinks.length > 0) {
                scopedLinks = listLinks;
            }
        }
    }

    const numbers = new Set();
    for (const link of scopedLinks) {
        let labelText = '';
        if (link.childNodes && link.childNodes.length > 0) {
            const directText = [...link.childNodes]
                .filter((node) => node.nodeType === 3)
                .map((node) => node.textContent || '')
                .join('')
                .trim();
            if (directText) {
                labelText = directText;
            }
        }
        if (!labelText) {
            labelText = String(link.textContent || '').trim();
        }
        const match = labelText.match(/^\s*(\d+)\s*(?:上次觀看|NEW)?\s*$/i);
        if (match) {
            const num = Number(match[1]);
            if (Number.isInteger(num) && num >= 1) {
                numbers.add(num);
            }
        }
    }

    return [...numbers].sort((a, b) => a - b);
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
 * Compute main-episode statistics for a Bangumi subject bundle.
 * Only positive main episodes (sort >= 1) contribute to season episode counts so prologue ep 0 does not shift offsets.
 * @param {Array<{ episode: Object, type: number }>} episodeItems
 * @param {Object|null} [subject]
 * @returns {{ mainEpisodes: Array<Object>, positiveMainEpisodes: Array<Object>, count: number, minSort: number|null, maxSort: number }}
 **/
function getBangumiMainEpisodeStats(episodeItems, subject = null) {
    const mainEpisodes = (Array.isArray(episodeItems) ? episodeItems : [])
        .filter((item) => item?.episode?.type === BANGUMI_EPISODE_TYPE.MAIN)
        .slice()
        .sort((a, b) => Number(a.episode.sort) - Number(b.episode.sort));

    const positiveMainEpisodes = mainEpisodes.filter((item) => {
        const sort = Number(item.episode.sort);
        return Number.isFinite(sort) && sort >= 1;
    });

    if (positiveMainEpisodes.length > 0) {
        const minSort = Number(positiveMainEpisodes[0].episode.sort);
        const maxSort = Number(positiveMainEpisodes[positiveMainEpisodes.length - 1].episode.sort);
        return {
            mainEpisodes,
            positiveMainEpisodes,
            count: positiveMainEpisodes.length,
            minSort,
            maxSort
        };
    }

    const fallbackEps = Number(subject?.eps || 0);
    const count = Number.isInteger(fallbackEps) && fallbackEps > 0 ? fallbackEps : 0;
    return {
        mainEpisodes,
        positiveMainEpisodes: [],
        count,
        minSort: count > 0 ? 1 : null,
        maxSort: count
    };
}

/**
 * Determine whether a Bangumi subject represents a main episodic series (TV/WEB or multi-episode OVA)
 * rather than a theatrical movie or single-episode special.
 * @param {Object|null} subject
 * @param {Array<{ episode: Object, type: number }>} episodeItems
 * @returns {boolean}
 **/
function isBangumiSeriesSubject(subject, episodeItems) {
    const platform = String(subject?.platform || '').trim();
    if (BANGUMI_SERIES_PLATFORMS.has(platform)) {
        return true;
    }
    if (platform === '剧场版' || platform === '劇場版') {
        return false;
    }
    const stats = getBangumiMainEpisodeStats(episodeItems, subject);
    return stats.count >= 4;
}

function parseBangumiDateTimestamp(dateStr) {
    const raw = String(dateStr ?? '').trim();
    if (!raw) {
        return null;
    }
    const ts = Date.parse(raw);
    return Number.isFinite(ts) ? ts : null;
}

function compareSubjectsChronologically(a, b, { descending = false } = {}) {
    const tsA = parseBangumiDateTimestamp(a?.date);
    const tsB = parseBangumiDateTimestamp(b?.date);
    if (tsA !== null && tsB !== null && tsA !== tsB) {
        return descending ? (tsB - tsA) : (tsA - tsB);
    }
    if (tsA !== null && tsB === null) {
        return -1;
    }
    if (tsA === null && tsB !== null) {
        return 1;
    }
    const idA = Number(a?.id || 0);
    const idB = Number(b?.id || 0);
    return descending ? (idB - idA) : (idA - idB);
}

/**
 * Walk Bangumi prequel / sequel relations from a base subject (plus any bangumi-data seed IDs)
 * to assemble an ordered chronological chain of anime series seasons `[S1, S2, ...]`.
 * Bridges through theatrical movies / short specials without counting them as TV seasons.
 * @param {number} baseSubjectId
 * @param {{
 *   loadBundle: (subjectId: number) => Promise<{ subject: Object, episodes: Array, collection?: Object|null }>,
 *   getRelations: (subjectId: number) => Promise<Array<Object>>,
 *   seedSubjectIds?: number[],
 *   maxSeasons?: number
 * }} options
 * @returns {Promise<Array<{ subject: Object, episodes: Array, collection?: Object|null }>>}
 **/
async function collectBangumiSeasonChain(baseSubjectId, {
    loadBundle,
    getRelations,
    seedSubjectIds = [],
    maxSeasons = BANGUMI_MAX_SEASON_CHAIN
}) {
    const baseId = Number(baseSubjectId);
    const baseBundle = await loadBundle(baseId);
    if (!baseBundle?.subject) {
        return [];
    }

    const visited = new Set([baseId]);

    const pickNextCandidate = async (currentId, direction) => {
        const relationSet = direction === 'prequel' ? BANGUMI_PREQUEL_RELATIONS : BANGUMI_SEQUEL_RELATIONS;
        let relations = [];
        try {
            relations = await getRelations(currentId);
        } catch {
            return null;
        }
        const candidates = (Array.isArray(relations) ? relations : []).filter((rel) => (
            Number(rel?.type) === 2
            && relationSet.has(String(rel?.relation || '').trim())
            && Number.isSafeInteger(Number(rel?.id))
            && Number(rel.id) > 0
            && !visited.has(Number(rel.id))
        ));
        if (candidates.length === 0) {
            return null;
        }

        const loaded = (await Promise.all(candidates.map(async (rel) => {
            try {
                const bundle = await loadBundle(Number(rel.id));
                return bundle?.subject ? bundle : null;
            } catch {
                return null;
            }
        }))).filter(Boolean);

        if (loaded.length === 0) {
            return null;
        }

        const descending = direction === 'prequel';
        const seriesWithEps = loaded
            .filter((bundle) => {
                if (!isBangumiSeriesSubject(bundle.subject, bundle.episodes)) {
                    return false;
                }
                const stats = getBangumiMainEpisodeStats(bundle.episodes, bundle.subject);
                return stats.count > 0;
            })
            .sort((a, b) => compareSubjectsChronologically(a.subject, b.subject, { descending }));

        if (seriesWithEps.length > 0) {
            return { kind: 'series', bundle: seriesWithEps[0] };
        }

        const bridges = loaded
            .filter((bundle) => !isBangumiSeriesSubject(bundle.subject, bundle.episodes))
            .sort((a, b) => compareSubjectsChronologically(a.subject, b.subject, { descending }));

        if (bridges.length > 0) {
            return { kind: 'bridge', bundle: bridges[0] };
        }

        return null;
    };

    const walkDirection = async (startId, direction, limitCount) => {
        const collected = [];
        let cursorId = startId;
        let bridgeHops = 0;

        while (collected.length < limitCount) {
            const next = await pickNextCandidate(cursorId, direction);
            if (!next) {
                break;
            }
            const nextId = Number(next.bundle.subject.id);
            visited.add(nextId);
            if (next.kind === 'series') {
                collected.push(next.bundle);
                cursorId = nextId;
                bridgeHops = 0;
            } else if (bridgeHops < BANGUMI_MAX_BRIDGE_HOPS) {
                bridgeHops += 1;
                cursorId = nextId;
            } else {
                break;
            }
        }
        return collected;
    };

    const prequels = await walkDirection(baseId, 'prequel', Math.max(0, maxSeasons - 1));
    const chain = [...prequels.reverse(), baseBundle];

    const remainingSlots = Math.max(0, maxSeasons - chain.length);
    if (remainingSlots > 0) {
        const sequels = await walkDirection(baseId, 'sequel', remainingSlots);
        chain.push(...sequels);
    }

    // Merge any additional bangumi-data seed IDs sharing the same AniGamer acgSn if not already in chain
    const extraSeeds = (Array.isArray(seedSubjectIds) ? seedSubjectIds : [])
        .map((id) => Number(id))
        .filter((id) => Number.isSafeInteger(id) && id > 0 && !visited.has(id));

    if (extraSeeds.length > 0 && chain.length < maxSeasons) {
        const extraBundles = (await Promise.all(extraSeeds.map(async (id) => {
            visited.add(id);
            try {
                const bundle = await loadBundle(id);
                if (!bundle?.subject || !isBangumiSeriesSubject(bundle.subject, bundle.episodes)) {
                    return null;
                }
                const stats = getBangumiMainEpisodeStats(bundle.episodes, bundle.subject);
                return stats.count > 0 ? bundle : null;
            } catch {
                return null;
            }
        }))).filter(Boolean);

        if (extraBundles.length > 0) {
            chain.push(...extraBundles);
            chain.sort((a, b) => compareSubjectsChronologically(a.subject, b.subject));
            if (chain.length > maxSeasons) {
                chain.length = maxSeasons;
            }
        }
    }

    return chain;
}

/**
 * Organize an ordered list of Bangumi season bundles with cumulative episode ranges and automatic offsets.
 * Identity: `bgmSort = aniEp + autoOffset`, equivalently `aniEp = bgmSort - autoOffset`.
 * @param {Array<{ subject: Object, episodes: Array, collection?: Object|null }>} seasonBundles
 * @returns {Array<Object>}
 **/
function organizeBangumiSeasons(seasonBundles) {
    if (!Array.isArray(seasonBundles) || seasonBundles.length === 0) {
        return [];
    }
    let priorCount = 0;
    return seasonBundles.map((bundle, seasonIndex) => {
        const stats = getBangumiMainEpisodeStats(bundle.episodes, bundle.subject);
        const seasonBase = stats.minSort !== null && stats.minSort >= 2 ? stats.minSort : 1;
        const autoOffset = (seasonBase - 1) - priorCount;
        const globalStart = priorCount + 1;
        const globalEnd = priorCount + stats.count;
        const entry = {
            ...bundle,
            seasonIndex,
            mainCount: stats.count,
            minSort: stats.minSort,
            maxSort: stats.maxSort,
            priorCount,
            globalStart,
            globalEnd,
            autoOffset
        };
        priorCount += stats.count;
        return entry;
    });
}

/**
 * Compute the AniGamer-facing display episode number for a Bangumi episode item given the active offset.
 * Returns null for non-main episodes or when the computed number is not positive.
 * @param {Object} episode
 * @param {number} offset
 * @returns {number|null}
 **/
function getAniGamerDisplayEpisodeNumber(episode, offset = 0) {
    if (!episode || episode.type !== BANGUMI_EPISODE_TYPE.MAIN) {
        return null;
    }
    const sort = Number(episode.sort);
    const safeOffset = Number.isFinite(Number(offset)) ? Number(offset) : 0;
    if (!Number.isFinite(sort) || sort < 1) {
        return null;
    }
    const display = sort - safeOffset;
    if (!Number.isFinite(display) || display < 1) {
        return null;
    }
    return Math.abs(display - Math.round(display)) < 1e-6 ? Math.round(display) : display;
}

/**
 * Pure resolver that picks the matching season, episode, and effective offset from organized Bangumi seasons.
 * Handles:
 *  - Merged AniGamer entries (no season in title) mapped across multiple Bangumi seasons (reset or continuous sort)
 *  - Split AniGamer season entries starting at 1 or S1_last+1 against Bangumi seasons starting at 1 or S1_last+1
 * @param {Array<Object>} organizedSeasons
 * @param {number} baseSubjectId
 * @param {Object} context
 * @returns {{ activeSeason: Object|null, matchedEpisode: Object|null, offset: number, mode: 'direct'|'auto-offset'|'multi-season', seasons: Array<Object> }}
 **/
function resolveBangumiEpisodeFromOrganizedSeasons(organizedSeasons, baseSubjectId, context) {
    if (!Array.isArray(organizedSeasons) || organizedSeasons.length === 0) {
        return { activeSeason: null, matchedEpisode: null, offset: 0, mode: 'direct', seasons: [] };
    }

    const foundBaseIndex = organizedSeasons.findIndex((s) => Number(s.subject?.id) === Number(baseSubjectId));
    const baseIndex = foundBaseIndex >= 0 ? foundBaseIndex : 0;
    const baseSeason = organizedSeasons[baseIndex];

    const aniEpisodes = Array.isArray(context?.aniSeasonEpisodes) ? context.aniSeasonEpisodes : [];
    const aniMinEp = aniEpisodes.length > 0 ? aniEpisodes[0] : null;
    const aniMaxEp = aniEpisodes.length > 0 ? aniEpisodes[aniEpisodes.length - 1] : null;
    const epNum = context?.episodeNumber ?? null;
    const isNumericEpisode = (context?.episodeKind === 'main' || context?.episodeKind === 'special_number') && epNum !== null;
    const hasSeasonInTitle = Boolean(context?.hasSeasonInTitle);
    const isSplitAniGamerEntry = hasSeasonInTitle || (aniMinEp !== null && aniMinEp > 1);

    // Mode 1: AniGamer entry is a split season (explicit season in title OR episode list starts > 1)
    if (isSplitAniGamerEntry) {
        const directMatch = matchBangumiEpisode(baseSeason.episodes, context, 0);
        if (directMatch) {
            return {
                activeSeason: baseSeason,
                matchedEpisode: directMatch,
                offset: 0,
                mode: 'direct',
                seasons: [baseSeason]
            };
        }

        if (isNumericEpisode) {
            // Case B1: AniGamer continues from S1_last+1 (e.g. 13..24), Bangumi resets to 1..12
            if (baseSeason.maxSort > 0 && epNum > baseSeason.maxSort && (baseSeason.minSort === null || baseSeason.minSort <= 1)) {
                const candidateOffsets = [];
                if (baseSeason.priorCount > 0) {
                    candidateOffsets.push(-baseSeason.priorCount);
                }
                // Only use DOM aniMinEp fallback on baseSeason when it is a known sequel (priorCount > 0)
                // or when Bangumi has no linked sequels; otherwise let S1 fall through to Mode 2 so it resolves to S2.
                if (
                    (baseSeason.priorCount > 0 || organizedSeasons.length === 1)
                    && aniMinEp !== null
                    && aniMinEp > 1
                    && baseSeason.minSort !== null
                ) {
                    const domOffset = baseSeason.minSort - aniMinEp;
                    if (!candidateOffsets.includes(domOffset)) {
                        candidateOffsets.push(domOffset);
                    }
                }
                for (const candidateOffset of candidateOffsets) {
                    const matched = matchBangumiEpisode(baseSeason.episodes, context, candidateOffset);
                    if (matched) {
                        const adjustedSeason = { ...baseSeason, autoOffset: candidateOffset };
                        return {
                            activeSeason: adjustedSeason,
                            matchedEpisode: matched,
                            offset: candidateOffset,
                            mode: 'auto-offset',
                            seasons: [adjustedSeason]
                        };
                    }
                }
            }

            // Case B2: AniGamer starts from 1 (e.g. 1..12), Bangumi continues from S1_last+1 (e.g. sort 13..24)
            if (baseSeason.minSort !== null && baseSeason.minSort > 1 && epNum < baseSeason.minSort) {
                const candidateOffsets = [];
                const baseStart = (aniMinEp !== null && aniMinEp >= 1) ? aniMinEp : 1;
                candidateOffsets.push(baseSeason.minSort - baseStart);
                if (baseSeason.priorCount > 0 && !candidateOffsets.includes(baseSeason.priorCount)) {
                    candidateOffsets.push(baseSeason.priorCount);
                }
                for (const candidateOffset of candidateOffsets) {
                    const matched = matchBangumiEpisode(baseSeason.episodes, context, candidateOffset);
                    if (matched) {
                        const adjustedSeason = { ...baseSeason, autoOffset: candidateOffset };
                        return {
                            activeSeason: adjustedSeason,
                            matchedEpisode: matched,
                            offset: candidateOffset,
                            mode: 'auto-offset',
                            seasons: [adjustedSeason]
                        };
                    }
                }
            }
        }

        // Case B3/fallback: If baseSeason couldn't match (e.g. AniGamer S2 [13] accidentally matched S1,
        // or AniGamer merged S2+S3 starting from 1), fall through to multi-season lookup below.
        if (baseIndex > 0 && aniMinEp === 1 && isNumericEpisode && epNum > baseSeason.maxSort) {
            const subSeasons = organizeBangumiSeasons(organizedSeasons.slice(baseIndex));
            return resolveBangumiEpisodeFromOrganizedSeasons(subSeasons, baseSubjectId, {
                ...context,
                hasSeasonInTitle: false,
                aniSeasonEpisodes: aniEpisodes
            });
        }
    }

    // Mode 2: Multi-season merged lookup across organizedSeasons
    const matchInSeason = (season) => {
        if (season.minSort !== null && season.minSort >= 2 && epNum !== null && epNum >= season.minSort && epNum <= season.maxSort) {
            const direct = matchBangumiEpisode(season.episodes, context, 0);
            if (direct) {
                return { matched: direct, offset: 0 };
            }
        }
        const byAuto = matchBangumiEpisode(season.episodes, context, season.autoOffset);
        if (byAuto) {
            return { matched: byAuto, offset: season.autoOffset };
        }
        return null;
    };

    const buildMatchedResult = (season, hit) => {
        const isContainedSingleSplit = isSplitAniGamerEntry
            && aniMinEp !== null
            && aniMaxEp !== null
            && aniMinEp >= season.globalStart
            && aniMaxEp <= season.globalEnd;
        if (isContainedSingleSplit) {
            const adjustedSeason = { ...season, autoOffset: hit.offset };
            return {
                activeSeason: adjustedSeason,
                matchedEpisode: hit.matched,
                offset: hit.offset,
                mode: hit.offset !== 0 ? 'auto-offset' : 'direct',
                seasons: [adjustedSeason]
            };
        }
        return {
            activeSeason: season,
            matchedEpisode: hit.matched,
            offset: hit.offset,
            mode: organizedSeasons.length > 1 ? 'multi-season' : (hit.offset !== 0 ? 'auto-offset' : 'direct'),
            seasons: organizedSeasons
        };
    };

    if (isNumericEpisode) {
        const rangeNumber = context.episodeKind === 'special_number' ? Math.floor(epNum) : epNum;
        // Primary pass: season whose cumulative range covers epNum
        const rangedSeason = organizedSeasons.find((season) => (
            season.mainCount > 0
            && (
                (rangeNumber >= season.globalStart && rangeNumber <= season.globalEnd)
                || (season.seasonIndex === 0 && epNum > 0 && epNum < 1)
            )
        ));
        if (rangedSeason) {
            const hit = matchInSeason(rangedSeason);
            if (hit) {
                return buildMatchedResult(rangedSeason, hit);
            }
        }

        // Secondary pass: try all seasons in order in case of sort gaps or shifted numbers
        for (const season of organizedSeasons) {
            const hit = matchInSeason(season);
            if (hit) {
                return buildMatchedResult(season, hit);
            }
        }
    } else {
        const direct = matchBangumiEpisode(baseSeason.episodes, context, 0);
        if (direct) {
            return {
                activeSeason: baseSeason,
                matchedEpisode: direct,
                offset: 0,
                mode: organizedSeasons.length > 1 ? 'multi-season' : 'direct',
                seasons: organizedSeasons
            };
        }
    }

    // No episode matched (e.g. OVA or beyond known episodes): choose the most relevant season to display
    let fallbackSeason = baseSeason;
    if (isNumericEpisode && organizedSeasons.length > 1) {
        const lastSeason = organizedSeasons[organizedSeasons.length - 1];
        if (epNum > baseSeason.globalEnd) {
            fallbackSeason = lastSeason;
        }
    }
    const useMulti = organizedSeasons.length > 1 && (!isSplitAniGamerEntry || (aniMaxEp !== null && aniMaxEp > baseSeason.maxSort));
    return {
        activeSeason: fallbackSeason,
        matchedEpisode: null,
        offset: useMulti ? fallbackSeason.autoOffset : 0,
        mode: useMulti ? 'multi-season' : 'direct',
        seasons: useMulti ? organizedSeasons : [fallbackSeason]
    };
}

/**
 * Resolve subject bundle(s) and matched episode for an AniGamer context, automatically expanding
 * Bangumi season chains and computing offsets when needed (unless the user manually bound a subject).
 * Shared by both bangumi_sync.js and bangumi_comments.js.
 * @param {Object} context
 * @param {{ subjectId: number|null, offset: number, source: string, manual?: boolean, candidateSubjectIds?: number[] }} resolved
 * @param {{
 *   loadBundle: (subjectId: number) => Promise<{ subject: Object, episodes: Array, collection?: Object|null }>,
 *   getRelations?: (subjectId: number) => Promise<Array<Object>>,
 *   token?: string,
 *   forceReloadRelations?: boolean
 * }} options
 * @returns {Promise<{ activeSeason: Object|null, matchedEpisode: Object|null, offset: number, mode: string, seasons: Array<Object> }>}
 **/
async function resolveBangumiEpisodeWithSeasons(context, resolved, {
    loadBundle,
    getRelations = null,
    token = '',
    forceReloadRelations = false
}) {
    if (!resolved?.subjectId) {
        return { activeSeason: null, matchedEpisode: null, offset: 0, mode: 'direct', seasons: [] };
    }

    const baseBundle = await loadBundle(resolved.subjectId);
    if (!baseBundle?.subject) {
        return { activeSeason: null, matchedEpisode: null, offset: Number(resolved.offset || 0), mode: 'direct', seasons: [] };
    }

    const baseOffset = Number(resolved.offset || 0);
    const directMatch = matchBangumiEpisode(baseBundle.episodes, context, baseOffset);
    const singleOrganized = organizeBangumiSeasons([baseBundle]);
    if (singleOrganized[0]) {
        singleOrganized[0].autoOffset = baseOffset;
    }

    // Respect explicit manual subject/offset bindings
    if (resolved.manual) {
        return {
            activeSeason: singleOrganized[0] || null,
            matchedEpisode: directMatch,
            offset: baseOffset,
            mode: 'direct',
            seasons: singleOrganized
        };
    }

    const baseStats = getBangumiMainEpisodeStats(baseBundle.episodes, baseBundle.subject);
    const aniEpisodes = Array.isArray(context?.aniSeasonEpisodes) ? context.aniSeasonEpisodes : [];
    const aniMaxEp = aniEpisodes.length > 0 ? aniEpisodes[aniEpisodes.length - 1] : null;
    const isNumericEpisode = (context?.episodeKind === 'main' || context?.episodeKind === 'special_number')
        && context?.episodeNumber !== null;
    const hasMultipleCandidates = Array.isArray(resolved.candidateSubjectIds) && resolved.candidateSubjectIds.length > 1;

    const shouldExpand = (
        (!directMatch && isNumericEpisode)
        || (!context?.hasSeasonInTitle && aniMaxEp !== null && baseStats.maxSort > 0 && aniMaxEp > baseStats.maxSort)
        || (!context?.hasSeasonInTitle && hasMultipleCandidates)
    );

    if (!shouldExpand) {
        return {
            activeSeason: singleOrganized[0] || null,
            matchedEpisode: directMatch,
            offset: baseOffset,
            mode: 'direct',
            seasons: singleOrganized
        };
    }

    const fetchRelations = getRelations
        || ((id) => bangumiGetSubjectRelations(id, { token, forceReload: forceReloadRelations }));

    let chain = [baseBundle];
    try {
        const discovered = await collectBangumiSeasonChain(resolved.subjectId, {
            loadBundle,
            getRelations: fetchRelations,
            seedSubjectIds: resolved.candidateSubjectIds || []
        });
        if (discovered.length > 0) {
            chain = discovered;
        }
    } catch {
        chain = [baseBundle];
    }

    const organized = organizeBangumiSeasons(chain);
    return resolveBangumiEpisodeFromOrganizedSeasons(organized, resolved.subjectId, context);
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
 * Update a watch history entry in-place by sn, preserving its watchedAt timestamp and order.
 * @param {Array<Object>} history
 * @param {string|number} sn
 * @param {Object} patch
 * @returns {Array<Object>}
 **/
function updateWatchHistoryItemInPlace(history, sn, patch) {
    const list = Array.isArray(history) ? history : [];
    const targetSn = sn ? String(sn) : '';
    if (!targetSn) {
        return list;
    }
    let changed = false;
    const next = list.map((item) => {
        if (!item || typeof item !== 'object' || String(item.sn) !== targetSn) {
            return item;
        }
        changed = true;
        return {
            ...item,
            ...patch,
            watchedAt: item.watchedAt ?? patch.watchedAt ?? Date.now()
        };
    });
    return changed ? next : list;
}

/**
 * Reconcile pending/unmatched local watch history entries against known Bangumi episode collections.
 * Entries whose corresponding Bangumi episode is already marked DONE are updated in-place to 'synced'.
 * @param {Array<Object>} history
 * @param {{ subject: Object, episodes: Array<{ episode: Object, type: number }>, offset?: number, animeKey?: string, acgSn?: string|null, title?: string, currentSn?: string|null, currentMatchedEpisode?: { episode: Object, type: number }|null }} options
 * @returns {{ history: Array<Object>, updatedCount: number }}
 **/
function reconcileWatchHistoryWithEpisodes(history, {
    subject,
    episodes = [],
    offset = 0,
    animeKey = '',
    acgSn = null,
    title = '',
    currentSn = null,
    currentMatchedEpisode = null
} = {}) {
    const list = Array.isArray(history) ? history : [];
    if (!subject?.id || list.length === 0) {
        return { history: list, updatedCount: 0 };
    }
    const subjectId = Number(subject.id);
    const subjectName = subject.name_cn || subject.name || title || '';
    const normalizedTitle = normalizeAnimeTitle(title);
    const normalizedSubjectNames = [subject.name_cn, subject.name].map(normalizeAnimeTitle).filter(Boolean);
    const targetSn = currentSn ? String(currentSn) : '';
    let updatedCount = 0;

    const next = list.map((item) => {
        if (!item || typeof item !== 'object') {
            return item;
        }
        if (item.syncStatus !== 'pending' && item.syncStatus !== 'unmatched') {
            return item;
        }

        let matched = null;
        if (targetSn && String(item.sn) === targetSn && currentMatchedEpisode?.episode?.id) {
            matched = currentMatchedEpisode;
        } else {
            const itemNormTitle = normalizeAnimeTitle(item.title);
            const belongsToSubject = (
                (item.bgmSubjectId && Number(item.bgmSubjectId) === subjectId)
                || (animeKey && item.animeKey && item.animeKey === animeKey)
                || (acgSn && item.acgSn && String(item.acgSn) === String(acgSn))
                || (normalizedTitle && itemNormTitle && itemNormTitle === normalizedTitle)
                || (itemNormTitle && normalizedSubjectNames.includes(itemNormTitle))
            );
            if (!belongsToSubject) {
                return item;
            }
            if (item.bgmEpisodeId) {
                matched = episodes.find((ep) => Number(ep?.episode?.id) === Number(item.bgmEpisodeId)) || null;
            }
            if (!matched && item.episodeLabel) {
                const parsed = parseAnimeTitleAndEpisode(`${item.title || ''} [${item.episodeLabel}]`);
                matched = matchBangumiEpisode(episodes, parsed, offset);
            }
        }

        if (!matched?.episode?.id || matched.type !== BANGUMI_EPISODE_COLLECTION_TYPE.DONE) {
            return item;
        }

        updatedCount += 1;
        return {
            ...item,
            bgmSubjectId: subjectId,
            bgmSubjectName: subjectName || item.bgmSubjectName || '',
            bgmEpisodeId: matched.episode.id,
            syncStatus: 'synced',
            lastError: ''
        };
    });

    return { history: updatedCount > 0 ? next : list, updatedCount };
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
    if (state.lastError && !state.subject) {
        return {
            label: 'BGM: 連線異常',
            title: `無法連線 Bangumi API（${state.lastError}），點擊檢查狀態或重試`,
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

function updateBangumiWatchHistoryInPlace(sn, patch) {
    const latest = getBangumiWatchHistory();
    const updated = updateWatchHistoryItemInPlace(latest, sn, patch);
    if (updated !== latest) {
        GM_setValue(BANGUMI_STORAGE_KEYS.WATCH_HISTORY, updated);
    }
    return updated;
}

function reconcileBangumiWatchHistoryForBundles(bundles, context = {}, matchedEpisode = null) {
    if (!Array.isArray(bundles) || bundles.length === 0) {
        return 0;
    }
    let current = getBangumiWatchHistory();
    let totalUpdated = 0;
    for (const bundle of bundles) {
        if (!bundle?.subject?.id) {
            continue;
        }
        const isMatchedBundle = matchedEpisode?.episode?.id
            && (bundle.episodes || []).some((ep) => ep?.episode?.id === matchedEpisode.episode.id);
        const { history: next, updatedCount } = reconcileWatchHistoryWithEpisodes(current, {
            subject: bundle.subject,
            episodes: bundle.episodes || [],
            offset: bundle.offset ?? bundle.autoOffset ?? 0,
            animeKey: context.animeKey || '',
            acgSn: context.acgSn || null,
            title: context.title || '',
            currentSn: isMatchedBundle ? (context.sn || null) : null,
            currentMatchedEpisode: isMatchedBundle ? matchedEpisode : null
        });
        if (updatedCount > 0) {
            current = next;
            totalUpdated += updatedCount;
        }
    }
    if (totalUpdated > 0) {
        GM_setValue(BANGUMI_STORAGE_KEYS.WATCH_HISTORY, current);
    }
    return totalUpdated;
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
    const hasSeasonInTitle = hasExplicitSeasonInTitle(parsed.title);
    const aniSeasonEpisodes = readAniGamerSeasonEpisodeNumbers(document, sn);
    return {
        sn,
        acgSn,
        animeKey,
        rawTitle,
        hasSeasonInTitle,
        aniSeasonEpisodes,
        ...parsed
    };
}

/**
 * Resolve the Bangumi subject ID and episode offset for an AniGamer video context.
 * Checks saved manual/cached mappings, bangumi-data index, then Bangumi subject search.
 * Works both with and without an access token.
 * @param {Object} context
 * @param {{ token?: string }} [config]
 * @returns {Promise<{ subjectId: number|null, offset: number, source: string, manual: boolean, candidateSubjectIds: number[] }>}
 **/
async function resolveBangumiSubjectForContext(context, config = {}) {
    const mappings = getBangumiSubjectMappings();
    const saved = context?.animeKey ? mappings[context.animeKey] : null;
    if (saved?.subjectId && saved.manual) {
        return {
            subjectId: Number(saved.subjectId),
            offset: Number(saved.offset || 0),
            source: 'cache',
            manual: true,
            candidateSubjectIds: [Number(saved.subjectId)]
        };
    }

    const dataIndex = await loadBangumiDataIndex();
    const gamerMultiIds = (context?.acgSn && Array.isArray(dataIndex?.byGamerIds?.[context.acgSn]))
        ? dataIndex.byGamerIds[context.acgSn].map(Number).filter((id) => Number.isSafeInteger(id) && id > 0)
        : [];

    if (saved?.subjectId) {
        const savedId = Number(saved.subjectId);
        const candidates = gamerMultiIds.includes(savedId)
            ? gamerMultiIds
            : [savedId, ...gamerMultiIds];
        return {
            subjectId: savedId,
            offset: Number(saved.offset || 0),
            source: 'cache',
            manual: false,
            candidateSubjectIds: candidates
        };
    }

    if (dataIndex) {
        if (context?.acgSn && dataIndex.byGamerId?.[context.acgSn]) {
            const firstId = Number(dataIndex.byGamerId[context.acgSn]);
            return {
                subjectId: firstId,
                offset: 0,
                source: 'bangumi-data-id',
                manual: false,
                candidateSubjectIds: gamerMultiIds.length > 0 ? gamerMultiIds : [firstId]
            };
        }
        const normalized = normalizeAnimeTitle(context?.title);
        if (normalized && dataIndex.byTitle?.[normalized]) {
            const matchedId = Number(dataIndex.byTitle[normalized]);
            return {
                subjectId: matchedId,
                offset: 0,
                source: 'bangumi-data-title',
                manual: false,
                candidateSubjectIds: [matchedId]
            };
        }
    }

    if (context?.title) {
        const token = config?.tokenInvalid ? '' : (config?.token || '');
        const results = await bangumiSearchSubjects(context.title, { token, limit: 8 });
        const best = pickBestSearchSubject(results, context.title);
        if (best?.id) {
            const bestId = Number(best.id);
            if (context.animeKey) {
                saveBangumiSubjectMapping(context.animeKey, {
                    subjectId: bestId,
                    offset: 0,
                    title: best.name_cn || best.name || context.title,
                    manual: false
                });
            }
            return {
                subjectId: bestId,
                offset: 0,
                source: 'search',
                manual: false,
                candidateSubjectIds: [bestId]
            };
        }
    }

    return { subjectId: null, offset: 0, source: 'none', manual: false, candidateSubjectIds: [] };
}

function createBangumiSyncController() {
    const state = {
        context: null,
        subject: null,
        collection: null,
        episodes: [],
        seasons: [],
        activeSeason: null,
        resolutionMode: 'direct',
        matchedEpisode: null,
        offset: 0,
        loading: false,
        lastError: '',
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
            state.seasons = [];
            state.activeSeason = null;
            state.resolutionMode = 'direct';
            state.matchedEpisode = null;
            state.loading = false;
            state.lastError = '';
            notify();
            return;
        }

        if (!context.sn || !context.title) {
            state.loading = false;
            state.lastError = '';
            notify();
            return;
        }

        state.loading = true;
        state.lastError = '';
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
                state.seasons = [];
                state.activeSeason = null;
                state.resolutionMode = 'direct';
                state.matchedEpisode = null;
                state.loading = false;
                notify();
                return;
            }

            const result = await resolveBangumiEpisodeWithSeasons(context, resolved, {
                loadBundle: (id) => loadSubjectBundle(id, config, { forceReload: forceReloadSubject }),
                token: config.token,
                forceReloadRelations: forceReloadSubject
            });
            if (version !== state.resolveVersion) {
                return;
            }
            const activeSeason = result.activeSeason;
            state.seasons = result.seasons;
            state.activeSeason = activeSeason;
            state.resolutionMode = result.mode;
            state.subject = activeSeason?.subject ?? null;
            state.collection = activeSeason?.collection ?? null;
            state.episodes = activeSeason?.episodes ?? [];
            state.offset = result.offset;
            state.matchedEpisode = result.matchedEpisode;

            const bundlesToReconcile = state.seasons.length > 0
                ? state.seasons
                : (state.subject ? [{ subject: state.subject, episodes: state.episodes, offset: state.offset }] : []);
            reconcileBangumiWatchHistoryForBundles(bundlesToReconcile, context, state.matchedEpisode);
        } catch (error) {
            if (version !== state.resolveVersion) {
                return;
            }
            if (error instanceof BangumiApiError && error.status === 401) {
                markTokenInvalid();
                return;
            }
            state.lastError = error?.message || '無法連線 Bangumi API';
            console.error('Failed to resolve Bangumi episode:', error);
        } finally {
            if (version === state.resolveVersion) {
                state.loading = false;
                notify();
            }
        }
    }

    function getTargetSeasonBundle(targetSeason = null) {
        if (targetSeason?.subject) {
            return targetSeason;
        }
        if (state.activeSeason?.subject) {
            return state.activeSeason;
        }
        if (state.subject) {
            return {
                subject: state.subject,
                collection: state.collection,
                episodes: state.episodes
            };
        }
        return null;
    }

    function syncSeasonCollectionReference(seasonBundle, nextCollection, config) {
        if (!seasonBundle?.subject) {
            return;
        }
        seasonBundle.collection = nextCollection;
        if (state.activeSeason?.subject?.id === seasonBundle.subject.id) {
            state.activeSeason.collection = nextCollection;
        }
        if (state.subject?.id === seasonBundle.subject.id) {
            state.collection = nextCollection;
        }
        const cacheKey = `${seasonBundle.subject.id}:${getBangumiUserKey(config.user)}`;
        const cached = state.subjectCache.get(cacheKey);
        if (cached) {
            cached.collection = nextCollection;
        }
    }

    async function ensureSubjectCollected(seasonBundle, config) {
        if (!seasonBundle?.subject) {
            return false;
        }
        if (seasonBundle.collection) {
            return true;
        }
        if (!config.autoAddCollection) {
            return false;
        }
        await bangumiUpsertUserCollection(seasonBundle.subject.id, { type: BANGUMI_COLLECTION_TYPE.DOING }, config.token);
        syncSeasonCollectionReference(seasonBundle, { type: BANGUMI_COLLECTION_TYPE.DOING }, config);
        return true;
    }

    async function maybeAutoCompleteSubject(seasonBundle, config) {
        if (!config.autoCompleteSubject || !seasonBundle?.subject || !seasonBundle.collection) {
            return;
        }
        if (seasonBundle.collection.type !== BANGUMI_COLLECTION_TYPE.DOING
            && seasonBundle.collection.type !== BANGUMI_COLLECTION_TYPE.WISH) {
            return;
        }
        const mainEpisodes = (seasonBundle.episodes || []).filter((item) => item?.episode?.type === BANGUMI_EPISODE_TYPE.MAIN);
        if (mainEpisodes.length === 0) {
            return;
        }
        const expectedTotal = Number(seasonBundle.subject.total_episodes || seasonBundle.subject.eps || 0);
        if (expectedTotal > 0 && mainEpisodes.length < expectedTotal) {
            return;
        }
        const allMainDone = mainEpisodes.every((item) => item.type === BANGUMI_EPISODE_COLLECTION_TYPE.DONE);
        if (!allMainDone) {
            return;
        }
        const payload = buildCollectionPayloadPreservingExisting(seasonBundle.collection, BANGUMI_COLLECTION_TYPE.COLLECT);
        await bangumiUpsertUserCollection(seasonBundle.subject.id, payload, config.token);
        syncSeasonCollectionReference(
            seasonBundle,
            { ...seasonBundle.collection, type: BANGUMI_COLLECTION_TYPE.COLLECT },
            config
        );
    }

    async function markEpisodeStatus(episodeItem, nextType, { isAuto = false, showToast = true, targetSeason = null } = {}) {
        const config = getBangumiConfig();
        const context = state.context || readCurrentAnimeContext();
        const seasonBundle = getTargetSeasonBundle(targetSeason);
        const subject = seasonBundle?.subject || null;
        const subjectName = subject?.name_cn || subject?.name || context.title;

        if (!config.loggedIn || config.tokenInvalid) {
            if (!isAuto && showToast) {
                showFloatingMessage('請先在設定中登入 Bangumi', 2500);
            }
            return false;
        }

        if (!subject || !episodeItem?.episode?.id) {
            if (context.sn) {
                const hasApiError = Boolean(!subject && state.lastError);
                recordBangumiWatchHistory({
                    sn: context.sn,
                    acgSn: context.acgSn,
                    animeKey: context.animeKey,
                    title: context.title,
                    episodeLabel: context.episodeLabel,
                    bgmSubjectId: subject?.id ?? null,
                    bgmSubjectName: subjectName,
                    bgmEpisodeId: null,
                    syncStatus: hasApiError ? 'pending' : 'unmatched',
                    lastError: hasApiError ? state.lastError : (subject ? '找不到對應集數' : '未配對條目')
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
            if (!seasonBundle.collection) {
                const collected = await ensureSubjectCollected(seasonBundle, config);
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
                    syncSeasonCollectionReference(seasonBundle, null, config);
                    await ensureSubjectCollected(seasonBundle, config);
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
                await maybeAutoCompleteSubject(seasonBundle, config);
            }

            if (context.sn && (state.matchedEpisode?.episode?.id === episodeId || (!state.matchedEpisode && nextType === BANGUMI_EPISODE_COLLECTION_TYPE.DONE))) {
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
            if (nextType === BANGUMI_EPISODE_COLLECTION_TYPE.DONE) {
                reconcileBangumiWatchHistoryForBundles(
                    [{
                        subject,
                        episodes: seasonBundle.episodes || [episodeItem],
                        offset: seasonBundle.autoOffset ?? state.offset
                    }],
                    context,
                    state.matchedEpisode
                );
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

    async function markUpToEpisode(targetEpisodeItem, targetSeason = null) {
        const config = getBangumiConfig();
        const seasonBundle = getTargetSeasonBundle(targetSeason);
        const subject = seasonBundle?.subject || null;
        if (!config.loggedIn || config.tokenInvalid || !subject || !targetEpisodeItem?.episode) {
            return false;
        }
        const targetSort = Number(targetEpisodeItem.episode.sort);
        const candidates = (seasonBundle.episodes || []).filter((item) => (
            item?.episode?.type === targetEpisodeItem.episode.type
            && Number(item.episode.sort) <= targetSort
            && item.type !== BANGUMI_EPISODE_COLLECTION_TYPE.DONE
        ));
        const reconcileUpToHistory = () => {
            const context = state.context || readCurrentAnimeContext();
            const subjectName = subject.name_cn || subject.name || context.title;
            if (context.sn && state.matchedEpisode?.type === BANGUMI_EPISODE_COLLECTION_TYPE.DONE) {
                state.syncedSns.add(context.sn);
                recordBangumiWatchHistory({
                    sn: context.sn,
                    acgSn: context.acgSn,
                    animeKey: context.animeKey,
                    title: context.title,
                    episodeLabel: context.episodeLabel,
                    bgmSubjectId: state.subject?.id ?? subject.id,
                    bgmSubjectName: state.subject?.name_cn || state.subject?.name || subjectName,
                    bgmEpisodeId: state.matchedEpisode.episode.id,
                    syncStatus: 'synced',
                    lastError: ''
                });
            }
            reconcileBangumiWatchHistoryForBundles(
                [{
                    subject,
                    episodes: seasonBundle.episodes || [],
                    offset: seasonBundle.autoOffset ?? state.offset
                }],
                context,
                state.matchedEpisode
            );
        };

        if (candidates.length === 0) {
            reconcileUpToHistory();
            showFloatingMessage('截至此集的所有集數都已標記看過', 2000);
            notify();
            return true;
        }

        try {
            if (!seasonBundle.collection) {
                const collected = await ensureSubjectCollected(seasonBundle, config);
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
            reconcileUpToHistory();
            await maybeAutoCompleteSubject(seasonBundle, config);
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

    async function updateCollectionStatus(nextType, targetSeason = null) {
        const config = getBangumiConfig();
        const seasonBundle = getTargetSeasonBundle(targetSeason);
        const subject = seasonBundle?.subject || null;
        if (!config.loggedIn || config.tokenInvalid || !subject) {
            return false;
        }
        try {
            const payload = buildCollectionPayloadPreservingExisting(seasonBundle.collection, nextType);
            await bangumiUpsertUserCollection(subject.id, payload, config.token);
            syncSeasonCollectionReference(seasonBundle, { ...(seasonBundle.collection || {}), type: nextType }, config);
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
        const organized = organizeBangumiSeasons([bundle]);
        if (organized[0]) {
            organized[0].autoOffset = safeOffset;
        }
        state.seasons = organized;
        state.activeSeason = organized[0] || null;
        state.resolutionMode = 'direct';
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
                showToast: false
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

function formatStatusCheckTime(timestamp) {
    const date = new Date(Number(timestamp || 0));
    if (Number.isNaN(date.getTime())) {
        return '';
    }
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function applyApiStatusElement(el, result) {
    if (!el) {
        return;
    }
    if (!result) {
        el.textContent = '';
        el.className = 'anigamerkit-bgm-status';
        el.hidden = true;
        return;
    }
    const formatted = formatBangumiApiStatusResult(result);
    const timeText = formatStatusCheckTime(result.checkedAt);
    el.hidden = false;
    el.className = `anigamerkit-bgm-status is-${formatted.level}`;
    el.textContent = timeText ? `${formatted.summary} · ${timeText}` : formatted.summary;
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
    const unsynced = history.filter((item) => item.syncStatus === 'pending' || item.syncStatus === 'unmatched');
    if (unsynced.length === 0) {
        showFloatingMessage('沒有待同步或未配對的紀錄', 2000);
        return { retried: 0, succeeded: 0 };
    }

    let succeeded = 0;
    const userKey = getBangumiUserKey(config.user);
    const bundleCache = new Map();

    const loadRetryBundle = async (subjectId) => {
        const id = Number(subjectId);
        if (bundleCache.has(id)) {
            return bundleCache.get(id);
        }
        const subject = await bangumiGetSubject(id, { token: config.token });
        const collection = await bangumiGetUserCollection(userKey, id, config.token);
        const episodes = collection
            ? await bangumiGetUserEpisodeCollections(id, config.token)
            : await bangumiGetEpisodes(id, { token: config.token });
        const bundle = { subject, collection, episodes };
        bundleCache.set(id, bundle);
        return bundle;
    };

    for (const item of unsynced) {
        try {
            let targetBundle = null;
            let targetEpisode = null;

            if (item.bgmSubjectId && item.bgmEpisodeId) {
                targetBundle = await loadRetryBundle(item.bgmSubjectId);
                targetEpisode = (targetBundle.episodes || []).find(
                    (ep) => Number(ep?.episode?.id) === Number(item.bgmEpisodeId)
                ) || { episode: { id: Number(item.bgmEpisodeId) }, type: BANGUMI_EPISODE_COLLECTION_TYPE.NOT_COLLECTED };
            } else {
                const parsed = parseAnimeTitleAndEpisode(
                    item.episodeLabel ? `${item.title || ''} [${item.episodeLabel}]` : (item.title || '')
                );
                const title = parsed.title || item.title || '';
                const itemContext = {
                    sn: item.sn || null,
                    acgSn: item.acgSn || null,
                    animeKey: item.animeKey || getAnimeKey({ acgSn: item.acgSn, title }),
                    rawTitle: parsed.rawTitle,
                    title,
                    episodeLabel: parsed.episodeLabel || item.episodeLabel || '',
                    episodeNumber: parsed.episodeNumber,
                    episodeKind: parsed.episodeKind,
                    hasSeasonInTitle: hasExplicitSeasonInTitle(title),
                    aniSeasonEpisodes: []
                };
                const resolved = await resolveBangumiSubjectForContext(itemContext, config);
                if (!resolved.subjectId) {
                    updateBangumiWatchHistoryInPlace(item.sn, {
                        syncStatus: 'unmatched',
                        lastError: '未配對條目'
                    });
                    continue;
                }
                const result = await resolveBangumiEpisodeWithSeasons(itemContext, resolved, {
                    loadBundle: loadRetryBundle,
                    token: config.token
                });
                targetBundle = result.activeSeason;
                targetEpisode = result.matchedEpisode;
                if (!targetBundle?.subject?.id || !targetEpisode?.episode?.id) {
                    const resolvedSubject = targetBundle?.subject;
                    updateBangumiWatchHistoryInPlace(item.sn, {
                        bgmSubjectId: resolvedSubject?.id ?? resolved.subjectId,
                        bgmSubjectName: resolvedSubject?.name_cn || resolvedSubject?.name || item.bgmSubjectName || '',
                        syncStatus: 'unmatched',
                        lastError: '找不到對應集數'
                    });
                    continue;
                }
            }

            const subject = targetBundle.subject;
            const subjectId = Number(subject.id);
            const subjectName = subject.name_cn || subject.name || item.bgmSubjectName || item.title || '';
            const episodeId = targetEpisode.episode.id;

            if (targetEpisode.type !== BANGUMI_EPISODE_COLLECTION_TYPE.DONE) {
                if (!targetBundle.collection) {
                    if (!config.autoAddCollection) {
                        updateBangumiWatchHistoryInPlace(item.sn, {
                            bgmSubjectId: subjectId,
                            bgmSubjectName: subjectName,
                            bgmEpisodeId: episodeId,
                            syncStatus: 'pending',
                            lastError: '條目尚未加入 Bangumi 收藏'
                        });
                        continue;
                    }
                    await bangumiUpsertUserCollection(subjectId, { type: BANGUMI_COLLECTION_TYPE.DOING }, config.token);
                    targetBundle.collection = { type: BANGUMI_COLLECTION_TYPE.DOING };
                }
                await bangumiUpdateEpisodeCollection(episodeId, BANGUMI_EPISODE_COLLECTION_TYPE.DONE, config.token);
                targetEpisode.type = BANGUMI_EPISODE_COLLECTION_TYPE.DONE;
            }

            updateBangumiWatchHistoryInPlace(item.sn, {
                bgmSubjectId: subjectId,
                bgmSubjectName: subjectName,
                bgmEpisodeId: episodeId,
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
            updateBangumiWatchHistoryInPlace(item.sn, {
                syncStatus: 'pending',
                lastError: error.message || '同步失敗'
            });
        }
    }

    showFloatingMessage(`重試完成：成功 ${succeeded} / ${unsynced.length} 筆`, 2600);
    return { retried: unsynced.length, succeeded };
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
    retryBtn.title = '重新配對並向 Bangumi 核對或同步待重試／未配對的紀錄';
    retryBtn.addEventListener('click', async () => {
        retryBtn.disabled = true;
        retryBtn.textContent = '同步檢查中…';
        try {
            await retryPendingWatchHistory();
            renderWatchHistorySection(container, { onUpdated });
            onUpdated?.();
        } finally {
            retryBtn.disabled = false;
            retryBtn.textContent = '重試未同步項目';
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

    let lastApiStatus = null;
    let checkingApi = false;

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

        const apiStatusLine = document.createElement('p');
        applyApiStatusElement(apiStatusLine, lastApiStatus);

        const checkApiBtn = document.createElement('button');
        checkApiBtn.type = 'button';
        checkApiBtn.className = 'anigamerkit-bgm-btn is-secondary';
        checkApiBtn.textContent = checkingApi ? '檢查中…' : '檢查 API 狀態';
        checkApiBtn.disabled = checkingApi;
        checkApiBtn.addEventListener('click', async () => {
            if (checkingApi) {
                return;
            }
            checkingApi = true;
            checkApiBtn.disabled = true;
            checkApiBtn.textContent = '檢查中…';
            try {
                const candidateToken = tokenInput.value.trim() || (config.tokenInvalid ? '' : config.token);
                lastApiStatus = await bangumiCheckApiStatus({ token: candidateToken });
                applyApiStatusElement(apiStatusLine, lastApiStatus);
                if (lastApiStatus.api?.ok && activeBangumiController) {
                    const snap = activeBangumiController.getSnapshot();
                    if (snap.lastError || !snap.subject) {
                        activeBangumiController.refreshCurrentEpisode({ forceReloadSubject: true });
                    }
                }
            } finally {
                checkingApi = false;
                checkApiBtn.disabled = false;
                checkApiBtn.textContent = '檢查 API 狀態';
            }
        });
        accountActions.appendChild(checkApiBtn);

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
        accountBox.append(accountActions, apiStatusLine);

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
    let lastApiStatus = null;
    let checkingApi = false;
    dialog.addEventListener('close', () => {
        unsubscribe?.();
        dialog.remove();
    });
    document.body.appendChild(dialog);

    const runApiStatusCheck = async () => {
        if (checkingApi) {
            return;
        }
        checkingApi = true;
        renderDialog(controller.getSnapshot());
        try {
            const config = getBangumiConfig();
            const token = (config.loggedIn && !config.tokenInvalid) ? config.token : '';
            lastApiStatus = await bangumiCheckApiStatus({ token });
            if (lastApiStatus.api?.ok) {
                const snap = controller.getSnapshot();
                if (snap.lastError || !snap.subject) {
                    controller.refreshCurrentEpisode({ forceReloadSubject: true });
                }
            }
        } finally {
            checkingApi = false;
            if (dialog.open) {
                renderDialog(controller.getSnapshot());
            }
        }
    };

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

        const apiStatusEl = document.createElement('p');
        applyApiStatusElement(apiStatusEl, lastApiStatus);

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

        const leftActions = document.createElement('div');
        leftActions.className = 'anigamerkit-bgm-actions-group';

        const settingsBtn = document.createElement('button');
        settingsBtn.type = 'button';
        settingsBtn.className = 'anigamerkit-bgm-btn is-secondary';
        settingsBtn.textContent = '帳號與同步設定';
        settingsBtn.addEventListener('click', () => {
            dialog.close();
            openBangumiSettingsDialog(DEFAULT_SETTINGS);
        });

        const checkApiBtn = document.createElement('button');
        checkApiBtn.type = 'button';
        checkApiBtn.className = 'anigamerkit-bgm-btn is-secondary';
        checkApiBtn.textContent = checkingApi ? '檢查中…' : '檢查 API 狀態';
        checkApiBtn.title = '即時檢查 Bangumi API 連線狀態（無須重新整理頁面）';
        checkApiBtn.disabled = checkingApi;
        checkApiBtn.addEventListener('click', runApiStatusCheck);

        leftActions.append(settingsBtn, checkApiBtn);

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'anigamerkit-bgm-btn';
        closeBtn.textContent = '關閉';
        closeBtn.addEventListener('click', () => dialog.close());

        actions.append(leftActions, closeBtn);
        dialog.replaceChildren(title, tabs, apiStatusEl, body, actions);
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
        if (snapshot.lastError) {
            const errNotice = document.createElement('p');
            errNotice.className = 'anigamerkit-bgm-status is-error';
            errNotice.textContent = `無法連線 Bangumi API：${snapshot.lastError}。可點擊下方「檢查 API 狀態」重新檢測，無須重新整理頁面。`;
            container.appendChild(errNotice);
            return;
        }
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
    const seasons = Array.isArray(snapshot.seasons) ? snapshot.seasons : [];
    const isMultiSeason = seasons.length > 1;
    const seasonMeta = isMultiSeason && snapshot.activeSeason
        ? `自動分季：第 ${snapshot.activeSeason.seasonIndex + 1} 季（動畫瘋 ${snapshot.activeSeason.globalStart}–${snapshot.activeSeason.globalEnd}）`
        : (snapshot.offset
            ? `${snapshot.resolutionMode === 'auto-offset' ? '自動位移' : '集數位移'}: ${snapshot.offset > 0 ? '+' : ''}${snapshot.offset}`
            : '');
    subName.textContent = [
        subject.name && subject.name !== subject.name_cn ? subject.name : '',
        `ID: ${subject.id}`,
        seasonMeta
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
        const aniDisplayEp = getAniGamerDisplayEpisodeNumber(matched.episode, snapshot.offset);
        const epNumLabel = (aniDisplayEp !== null && aniDisplayEp !== Number(matched.episode.sort))
            ? `#${aniDisplayEp}（BGM #${matched.episode.sort}）`
            : `#${matched.episode.sort}`;
        const epMeta = document.createElement('p');
        epMeta.className = 'anigamerkit-bgm-muted';
        epMeta.textContent = `對應集數：${epNumLabel}${epTitle ? ` ${epTitle}` : ''}（${isDone ? '已看過' : '尚未看過'}）`;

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

    // Episode grid (grouped by Bangumi season when AniGamer merges multiple seasons)
    const gridCard = document.createElement('div');
    gridCard.className = 'anigamerkit-bgm-card';
    const gridHeader = document.createElement('div');
    gridHeader.className = 'anigamerkit-bgm-section-title';
    gridHeader.textContent = isMultiSeason
        ? `集數格子（已自動整理 ${seasons.length} 季，點擊切換看過／未看）`
        : '集數格子（點擊切換看過／未看）';
    gridCard.appendChild(gridHeader);

    const renderEpisodeCells = (episodeList, cellOffset, targetSeasonBundle) => {
        const grid = document.createElement('div');
        grid.className = 'anigamerkit-bgm-ep-grid';
        const visibleEpisodes = (episodeList || []).filter((item) => (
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

            const aniEpNum = isSp ? null : getAniGamerDisplayEpisodeNumber(item.episode, cellOffset);
            const displayLabel = isSp
                ? `SP${item.episode.sort}`
                : String(aniEpNum !== null ? aniEpNum : item.episode.sort);
            cell.textContent = displayLabel;

            const epPrefix = isSp
                ? `SP ${item.episode.sort}`
                : (aniEpNum !== null && aniEpNum !== Number(item.episode.sort)
                    ? `第 ${aniEpNum} 集（BGM #${item.episode.sort}）`
                    : `第 ${item.episode.sort} 集`);
            cell.title = [
                epPrefix,
                item.episode.name_cn || item.episode.name || '',
                isDone ? '（已看過）' : '（未看）'
            ].filter(Boolean).join(' ');

            cell.addEventListener('click', () => {
                controller.markEpisodeStatus(
                    item,
                    isDone ? BANGUMI_EPISODE_COLLECTION_TYPE.NOT_COLLECTED : BANGUMI_EPISODE_COLLECTION_TYPE.DONE,
                    { targetSeason: targetSeasonBundle }
                );
            });
            grid.appendChild(cell);
        });
        return grid;
    };

    if (isMultiSeason) {
        const groupsWrap = document.createElement('div');
        groupsWrap.className = 'anigamerkit-bgm-season-groups';
        seasons.forEach((season) => {
            const group = document.createElement('div');
            group.className = 'anigamerkit-bgm-season-group';
            const isActiveSeason = snapshot.activeSeason?.subject?.id === season.subject?.id;
            group.classList.toggle('is-active', isActiveSeason);

            const seasonHeader = document.createElement('div');
            seasonHeader.className = 'anigamerkit-bgm-season-header';

            const seasonTitleLink = document.createElement('a');
            seasonTitleLink.className = 'anigamerkit-bgm-link';
            seasonTitleLink.href = `https://bgm.tv/subject/${Number(season.subject.id)}`;
            seasonTitleLink.target = '_blank';
            seasonTitleLink.rel = 'noopener noreferrer';
            const seasonName = season.subject.name_cn || season.subject.name || `#${season.subject.id}`;
            seasonTitleLink.textContent = `第 ${season.seasonIndex + 1} 季 · ${seasonName} ↗`;

            const seasonBadge = document.createElement('span');
            seasonBadge.className = 'anigamerkit-bgm-muted';
            const colLabel = season.collection?.type ? BANGUMI_COLLECTION_LABELS[season.collection.type] : '';
            const rangeText = season.mainCount > 0 ? `第 ${season.globalStart}–${season.globalEnd} 集` : '';
            seasonBadge.textContent = [rangeText, colLabel].filter(Boolean).join(' · ');

            seasonHeader.append(seasonTitleLink, seasonBadge);
            group.append(seasonHeader, renderEpisodeCells(season.episodes, season.autoOffset, season));
            groupsWrap.appendChild(group);
        });
        gridCard.appendChild(groupsWrap);
    } else {
        gridCard.appendChild(renderEpisodeCells(snapshot.episodes, snapshot.offset, snapshot.activeSeason));
    }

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
