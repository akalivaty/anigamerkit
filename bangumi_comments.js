'use strict';

const BANGUMI_COMMENTS_PAGE_SIZE = 25;
const BANGUMI_REPLIES_PREVIEW_COUNT = 2;
const BANGUMI_COMMENTS_WAIT_TIMEOUT = 15000;
const BANGUMI_BBCODE_SAFE_COLOR_RE = /^(?:#[0-9a-f]{3,6}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|[a-z]{3,20})$/i;
const BANGUMI_BBCODE_KNOWN_TAGS = new Set(['quote', 'mask', 'b', 'i', 'u', 's', 'code', 'color', 'size', 'url', 'img']);

let activeBangumiCommentsController = null;

/**
 * Validate an external URL for safe http(s) linking or image embedding.
 * @param {string} rawUrl
 * @returns {string|null}
 **/
function toSafeBangumiHttpUrl(rawUrl) {
    const trimmed = String(rawUrl ?? '').trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        return parsed.href;
    } catch {
        return null;
    }
}

/**
 * Parse a Bangumi BBCode comment string into a safe AST.
 * Supports quote, mask, b, i, u, s, code, color, size, url, img, (bgmN) smiles, and bare http(s) URLs.
 * @param {string} rawText
 * @returns {Array<Object>}
 **/
function parseBangumiBbcode(rawText) {
    const input = String(rawText ?? '').replace(/\r\n?/g, '\n');
    if (!input) {
        return [];
    }

    const root = { type: 'root', children: [] };
    const stack = [root];
    const tagRe = /\[(\/?)(quote|mask|b|i|u|s|code|color|size|url|img)(?:=([^\]]*))?\]/gi;

    let cursor = 0;
    let match;

    const appendPlainText = (text) => {
        if (!text) {
            return;
        }
        const current = stack[stack.length - 1];
        if (current.type === 'code' || current.type === 'img') {
            current.children.push({ type: 'text', value: text });
            return;
        }
        const insideLink = stack.some((node) => node.type === 'url');
        const inlineRe = insideLink
            ? /\(bgm(\d{1,3})\)/gi
            : /\(bgm(\d{1,3})\)|(https?:\/\/[^\s<>"'\[\]()]+)/gi;

        let innerCursor = 0;
        let inlineMatch;
        while ((inlineMatch = inlineRe.exec(text)) !== null) {
            if (inlineMatch.index > innerCursor) {
                current.children.push({ type: 'text', value: text.slice(innerCursor, inlineMatch.index) });
            }
            if (inlineMatch[1]) {
                const num = Number(inlineMatch[1]);
                const url = getBangumiSmileUrl(num);
                if (url) {
                    current.children.push({ type: 'smile', num, url, raw: inlineMatch[0] });
                } else {
                    current.children.push({ type: 'text', value: inlineMatch[0] });
                }
            } else if (inlineMatch[2]) {
                // Trim trailing punctuation that commonly follows bare URLs in prose
                const trimmedUrl = inlineMatch[2].replace(/[.,;:!?。，；：！？]+$/, '');
                const trailing = inlineMatch[2].slice(trimmedUrl.length);
                const safeHref = toSafeBangumiHttpUrl(trimmedUrl);
                if (safeHref) {
                    current.children.push({
                        type: 'url',
                        attr: safeHref,
                        children: [{ type: 'text', value: trimmedUrl }]
                    });
                    if (trailing) {
                        current.children.push({ type: 'text', value: trailing });
                    }
                } else {
                    current.children.push({ type: 'text', value: inlineMatch[0] });
                }
            }
            innerCursor = inlineRe.lastIndex;
        }
        if (innerCursor < text.length) {
            current.children.push({ type: 'text', value: text.slice(innerCursor) });
        }
    };

    while ((match = tagRe.exec(input)) !== null) {
        const isClosing = match[1] === '/';
        const tagName = match[2].toLowerCase();
        const attr = typeof match[3] === 'string' ? match[3].trim() : '';
        const top = stack[stack.length - 1];

        // Inside [code] or [img], ignore all tags except the matching closing tag
        if ((top.type === 'code' || top.type === 'img') && !(isClosing && top.type === tagName)) {
            continue;
        }

        if (match.index > cursor) {
            appendPlainText(input.slice(cursor, match.index));
        }

        if (!isClosing) {
            if (BANGUMI_BBCODE_KNOWN_TAGS.has(tagName)) {
                const node = { type: tagName, attr, rawOpen: match[0], children: [] };
                top.children.push(node);
                stack.push(node);
            } else {
                appendPlainText(match[0]);
            }
        } else {
            let openIndex = -1;
            for (let i = stack.length - 1; i >= 1; i -= 1) {
                if (stack[i].type === tagName) {
                    openIndex = i;
                    break;
                }
            }
            if (openIndex !== -1) {
                // Unwind any unclosed inner tags gracefully before closing the matched tag
                while (stack.length - 1 > openIndex) {
                    const unclosed = stack.pop();
                    const parent = stack[stack.length - 1];
                    const idx = parent.children.lastIndexOf(unclosed);
                    if (idx !== -1) {
                        parent.children.splice(idx, 1, { type: 'text', value: unclosed.rawOpen }, ...unclosed.children);
                    }
                }
                stack.pop();
            } else {
                appendPlainText(match[0]);
            }
        }

        cursor = tagRe.lastIndex;
    }

    if (cursor < input.length) {
        appendPlainText(input.slice(cursor));
    }

    // Flatten any unclosed tags remaining on the stack
    while (stack.length > 1) {
        const unclosed = stack.pop();
        const parent = stack[stack.length - 1];
        const idx = parent.children.lastIndexOf(unclosed);
        if (idx !== -1) {
            parent.children.splice(idx, 1, { type: 'text', value: unclosed.rawOpen }, ...unclosed.children);
        }
    }

    return root.children;
}

function collectBbcodePlainText(nodes) {
    if (!Array.isArray(nodes)) {
        return '';
    }
    return nodes.map((node) => {
        if (node.type === 'text') {
            return node.value;
        }
        if (node.type === 'smile') {
            return node.raw;
        }
        return collectBbcodePlainText(node.children);
    }).join('');
}

/**
 * Render Bangumi BBCode AST nodes into safe DOM nodes (never uses innerHTML).
 * @param {string} rawText
 * @param {Document} [doc]
 * @returns {DocumentFragment}
 **/
function renderBangumiBbcode(rawText, doc = document) {
    const fragment = doc.createDocumentFragment();
    const nodes = parseBangumiBbcode(rawText);

    const appendTextWithBreaks = (parent, text) => {
        const parts = String(text).split('\n');
        parts.forEach((part, index) => {
            if (part) {
                parent.appendChild(doc.createTextNode(part));
            }
            if (index < parts.length - 1) {
                parent.appendChild(doc.createElement('br'));
            }
        });
    };

    const buildNode = (node) => {
        if (node.type === 'text') {
            const frag = doc.createDocumentFragment();
            appendTextWithBreaks(frag, node.value);
            return frag;
        }

        if (node.type === 'smile') {
            const img = doc.createElement('img');
            img.className = 'anigamerkit-bgm-smile';
            img.src = node.url;
            img.alt = node.raw;
            img.title = node.raw;
            img.loading = 'lazy';
            img.referrerPolicy = 'no-referrer';
            img.addEventListener('error', () => {
                img.replaceWith(doc.createTextNode(node.raw));
            }, { once: true });
            return img;
        }

        if (node.type === 'img') {
            const rawUrl = collectBbcodePlainText(node.children).trim();
            const safeUrl = toSafeBangumiHttpUrl(rawUrl);
            if (!safeUrl) {
                return doc.createTextNode(rawUrl || '[圖片]');
            }
            const link = doc.createElement('a');
            link.className = 'anigamerkit-bgm-comment-img-link';
            link.href = safeUrl;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';

            const img = doc.createElement('img');
            img.className = 'anigamerkit-bgm-comment-img';
            img.src = safeUrl;
            img.alt = 'Bangumi 討論附圖';
            img.loading = 'lazy';
            img.referrerPolicy = 'no-referrer';
            img.addEventListener('error', () => {
                link.textContent = `[圖片載入失敗：${safeUrl}]`;
            }, { once: true });

            link.appendChild(img);
            return link;
        }

        if (node.type === 'url') {
            const innerText = collectBbcodePlainText(node.children).trim();
            const candidate = node.attr || innerText;
            const safeUrl = toSafeBangumiHttpUrl(candidate);
            if (!safeUrl) {
                const span = doc.createElement('span');
                node.children.forEach((child) => span.appendChild(buildNode(child)));
                return span;
            }
            const link = doc.createElement('a');
            link.className = 'anigamerkit-bgm-comment-link';
            link.href = safeUrl;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            if (node.children.length > 0 && innerText) {
                node.children.forEach((child) => link.appendChild(buildNode(child)));
            } else {
                link.textContent = safeUrl;
            }
            return link;
        }

        if (node.type === 'mask') {
            const span = doc.createElement('span');
            span.className = 'anigamerkit-bgm-mask';
            span.tabIndex = 0;
            span.setAttribute('role', 'button');
            span.setAttribute('aria-pressed', 'false');
            span.title = '點擊顯示／隱藏防雷內容';
            node.children.forEach((child) => span.appendChild(buildNode(child)));
            const toggleMask = (event) => {
                if (event.target?.closest?.('a') && span.classList.contains('is-revealed')) {
                    return;
                }
                const revealed = span.classList.toggle('is-revealed');
                span.setAttribute('aria-pressed', String(revealed));
            };
            span.addEventListener('click', toggleMask);
            span.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    toggleMask(event);
                }
            });
            return span;
        }

        if (node.type === 'quote') {
            const quote = doc.createElement('blockquote');
            quote.className = 'anigamerkit-bgm-quote';
            node.children.forEach((child) => quote.appendChild(buildNode(child)));
            return quote;
        }

        if (node.type === 'code') {
            const code = doc.createElement('code');
            code.className = 'anigamerkit-bgm-code';
            code.textContent = collectBbcodePlainText(node.children);
            return code;
        }

        const tagMap = { b: 'strong', i: 'em', u: 'u', s: 'del' };
        if (tagMap[node.type]) {
            const el = doc.createElement(tagMap[node.type]);
            node.children.forEach((child) => el.appendChild(buildNode(child)));
            return el;
        }

        if (node.type === 'color') {
            const span = doc.createElement('span');
            if (BANGUMI_BBCODE_SAFE_COLOR_RE.test(node.attr)) {
                span.style.color = node.attr;
            }
            node.children.forEach((child) => span.appendChild(buildNode(child)));
            return span;
        }

        if (node.type === 'size') {
            const span = doc.createElement('span');
            const parsedSize = Number.parseInt(node.attr, 10);
            if (Number.isFinite(parsedSize) && parsedSize > 0) {
                const clamped = Math.min(22, Math.max(11, parsedSize));
                span.style.fontSize = `${clamped}px`;
            }
            node.children.forEach((child) => span.appendChild(buildNode(child)));
            return span;
        }

        const fallback = doc.createDocumentFragment();
        node.children.forEach((child) => fallback.appendChild(buildNode(child)));
        return fallback;
    };

    nodes.forEach((node) => fragment.appendChild(buildNode(node)));
    return fragment;
}

/**
 * Filter deleted/hidden comments while preserving deleted parent stubs that still hold visible replies,
 * and annotate each top-level comment with its original 1-based floor number.
 * @param {Array<Object>} rawComments
 * @returns {Array<Object>}
 **/
function filterVisibleBangumiComments(rawComments) {
    if (!Array.isArray(rawComments)) {
        return [];
    }
    const result = [];
    rawComments.forEach((comment, index) => {
        if (!comment || typeof comment !== 'object') {
            return;
        }
        const visibleReplies = Array.isArray(comment.replies)
            ? comment.replies.filter((reply) => reply && Number(reply.state ?? 0) === 0)
            : [];
        const isNormal = Number(comment.state ?? 0) === 0;
        if (!isNormal && visibleReplies.length === 0) {
            return;
        }
        result.push({
            ...comment,
            floor: index + 1,
            isDeletedPlaceholder: !isNormal,
            reactions: Array.isArray(comment.reactions) ? comment.reactions : [],
            replies: visibleReplies
        });
    });
    return result;
}

function getBangumiCommentReactionCount(comment) {
    if (!Array.isArray(comment?.reactions)) {
        return 0;
    }
    return comment.reactions.reduce((sum, reaction) => (
        sum + (Array.isArray(reaction?.users) ? reaction.users.length : 0)
    ), 0);
}

/**
 * Sort Bangumi episode comments by popularity (reactions -> replies -> time), newest, or oldest.
 * @param {Array<Object>} comments
 * @param {'popular'|'newest'|'oldest'} sortBy
 * @returns {Array<Object>}
 **/
function sortBangumiComments(comments, sortBy = 'popular') {
    const list = Array.isArray(comments) ? [...comments] : [];
    if (sortBy === 'newest') {
        return list.sort((a, b) => (Number(b.createdAt || 0) - Number(a.createdAt || 0)) || (Number(b.id || 0) - Number(a.id || 0)));
    }
    if (sortBy === 'oldest') {
        return list.sort((a, b) => (Number(a.createdAt || 0) - Number(b.createdAt || 0)) || (Number(a.id || 0) - Number(b.id || 0)));
    }
    return list.sort((a, b) => {
        const reactionDiff = getBangumiCommentReactionCount(b) - getBangumiCommentReactionCount(a);
        if (reactionDiff !== 0) {
            return reactionDiff;
        }
        const replyDiff = (b.replies?.length || 0) - (a.replies?.length || 0);
        if (replyDiff !== 0) {
            return replyDiff;
        }
        return (Number(a.createdAt || 0) - Number(b.createdAt || 0)) || (Number(a.id || 0) - Number(b.id || 0));
    });
}

function isSameBangumiUser(candidate, currentUser) {
    if (!candidate || !currentUser) {
        return false;
    }
    if (candidate.id != null && currentUser.id != null && Number(candidate.id) === Number(currentUser.id)) {
        return true;
    }
    return Boolean(candidate.username && currentUser.username && String(candidate.username) === String(currentUser.username));
}

/**
 * Immutably apply a user's reaction add/switch/remove to a comment's reactions list.
 * Bangumi allows one active reaction per user per comment, so adding a new value replaces the previous one.
 * @param {Array<{ value: number, users: Array<Object> }>} reactions
 * @param {{ user: Object, value?: number, remove?: boolean }} change
 * @returns {Array<{ value: number, users: Array<Object> }>}
 **/
function applyLocalReactionChange(reactions, { user, value, remove = false }) {
    const list = Array.isArray(reactions) ? reactions : [];
    const next = [];

    for (const reaction of list) {
        if (!reaction || typeof reaction !== 'object') {
            continue;
        }
        const remainingUsers = Array.isArray(reaction.users)
            ? reaction.users.filter((u) => !isSameBangumiUser(u, user))
            : [];
        if (remainingUsers.length > 0) {
            next.push({ ...reaction, value: Number(reaction.value), users: remainingUsers });
        }
    }

    if (remove || !user || !Number.isInteger(Number(value))) {
        return next;
    }

    const targetValue = Number(value);
    const simpleUser = {
        id: user.id,
        username: user.username || '',
        nickname: user.nickname || user.username || ''
    };
    const existingBucket = next.find((item) => item.value === targetValue);
    if (existingBucket) {
        existingBucket.users = [...existingBucket.users, simpleUser];
    } else {
        next.push({ value: targetValue, users: [simpleUser] });
    }
    return next;
}

/**
 * Format a Unix timestamp in seconds (from Bangumi p1 API) into a compact local timestamp.
 * @param {number} unixSeconds
 * @returns {string}
 **/
function formatBangumiCommentTime(unixSeconds) {
    const sec = Number(unixSeconds);
    if (!Number.isFinite(sec) || sec <= 0) {
        return '';
    }
    const date = new Date(sec * 1000);
    if (Number.isNaN(date.getTime())) {
        return '';
    }
    const pad = (n) => String(n).padStart(2, '0');
    const year = date.getFullYear();
    const nowYear = new Date().getFullYear();
    const md = `${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
    const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return year === nowYear ? `${md} ${hm}` : `${year}/${md} ${hm}`;
}

function getBangumiUserProfileUrl(user) {
    const key = user?.username || user?.id;
    return key ? `https://bgm.tv/user/${encodeURIComponent(key)}` : null;
}

function getBangumiEpisodeLabel(episode, offset = 0) {
    if (!episode) {
        return '';
    }
    const isSp = episode.type === BANGUMI_EPISODE_TYPE.SP;
    const prefix = isSp ? 'SP' : 'EP';
    const rawNum = episode.sort ?? episode.ep ?? '?';
    const aniNum = (!isSp && typeof getAniGamerDisplayEpisodeNumber === 'function')
        ? getAniGamerDisplayEpisodeNumber(episode, offset)
        : null;
    const numLabel = (aniNum !== null && aniNum !== Number(episode.sort))
        ? `${aniNum} (BGM #${rawNum})`
        : String(rawNum);
    const title = episode.name_cn || episode.name || '';
    return title ? `${prefix} ${numLabel} · ${title}` : `${prefix} ${numLabel}`;
}

/**
 * Wrap AniGamer's comment board (.commend-title + #w-post-box) in a two-column layout
 * and mount the Bangumi discussion panel on the right. Idempotent.
 * @param {HTMLElement} commendTitle
 * @param {HTMLElement} postBox
 * @param {Document} [doc]
 * @returns {HTMLElement|null}
 **/
function mountBangumiCommentsLayout(commendTitle, postBox, doc = document) {
    const existing = doc.getElementById('anigamerkit-bgm-comments-panel');
    if (existing) {
        return existing;
    }
    if (!commendTitle || !postBox || !commendTitle.parentNode) {
        return null;
    }

    const parent = commendTitle.parentNode;
    const layout = doc.createElement('div');
    layout.id = 'anigamerkit-comments-layout';
    layout.className = 'container-player anigamerkit-comments-layout';

    const leftCol = doc.createElement('div');
    leftCol.className = 'anigamerkit-comments-left';

    const panel = doc.createElement('aside');
    panel.id = 'anigamerkit-bgm-comments-panel';
    panel.className = 'anigamerkit-bgm-comments-panel';
    panel.setAttribute('aria-label', 'Bangumi 單集討論');

    parent.insertBefore(layout, commendTitle);
    leftCol.appendChild(commendTitle);
    if (postBox.parentNode === parent) {
        leftCol.appendChild(postBox);
    }
    layout.append(leftCol, panel);
    return panel;
}

function createBangumiCommentsController(panel, DEFAULT_SETTINGS) {
    const state = {
        loadVersion: 0,
        context: null,
        subject: null,
        episodes: [],
        seasons: [],
        activeSeason: null,
        offset: 0,
        matchedEpisode: null,
        selectedEpisodeId: null,
        comments: [],
        sortBy: 'popular',
        visibleCount: BANGUMI_COMMENTS_PAGE_SIZE,
        loading: false,
        commentsLoading: false,
        errorMessage: '',
        apiStatus: null,
        checkingApiStatus: false,
        showMatchEditor: false,
        subjectCache: new Map(),
        pendingReactions: new Set(),
        expandedReplies: new Set()
    };

    let openPickerEl = null;

    const closeReactionPicker = () => {
        if (openPickerEl) {
            openPickerEl.remove();
            openPickerEl = null;
        }
    };

    const syncTheme = () => {
        const isDark = document.documentElement?.getAttribute('data-theme') === 'dark'
            || isCookieFlagEnabled(getCookie('ANIME_dark_theme'));
        panel.classList.toggle('is-dark', isDark);
    };

    const getAuthToken = () => {
        const config = getBangumiConfig();
        return (config.loggedIn && !config.tokenInvalid) ? config.token : '';
    };

    async function loadSubjectAndEpisodes(subjectId, { forceReload = false } = {}) {
        const token = getAuthToken();
        const cacheKey = `${subjectId}:${token ? 'auth' : 'anon'}`;
        if (!forceReload && state.subjectCache.has(cacheKey)) {
            return state.subjectCache.get(cacheKey);
        }
        const [subject, episodes] = await Promise.all([
            bangumiGetSubject(subjectId, { token }),
            bangumiGetEpisodes(subjectId, { token })
        ]);
        const bundle = { subject, episodes };
        state.subjectCache.set(cacheKey, bundle);
        return bundle;
    }

    async function loadCommentsForEpisode(episodeId, version) {
        if (!episodeId) {
            state.comments = [];
            state.commentsLoading = false;
            render();
            return;
        }
        state.commentsLoading = true;
        state.errorMessage = '';
        state.visibleCount = BANGUMI_COMMENTS_PAGE_SIZE;
        state.expandedReplies.clear();
        render();

        try {
            const raw = await bangumiGetEpisodeComments(episodeId, { token: getAuthToken() });
            if (version !== state.loadVersion) {
                return;
            }
            state.comments = filterVisibleBangumiComments(raw);
        } catch (error) {
            if (version !== state.loadVersion) {
                return;
            }
            if (error instanceof BangumiApiError && error.status === 401 && getAuthToken()) {
                // Retry anonymously so expired token does not block reading public comments
                try {
                    const fallbackRaw = await bangumiGetEpisodeComments(episodeId, { token: '' });
                    if (version !== state.loadVersion) {
                        return;
                    }
                    state.comments = filterVisibleBangumiComments(fallbackRaw);
                    return;
                } catch (retryError) {
                    state.errorMessage = retryError.message || '載入 Bangumi 討論失敗';
                    state.comments = [];
                    return;
                }
            }
            state.errorMessage = error.message || '載入 Bangumi 討論失敗';
            state.comments = [];
        } finally {
            if (version === state.loadVersion) {
                state.commentsLoading = false;
                render();
            }
        }
    }

    async function refresh({ forceReloadSubject = false, keepSelectedEpisode = false } = {}) {
        closeReactionPicker();
        const version = ++state.loadVersion;
        const context = readCurrentAnimeContext();
        const snChanged = state.context?.sn !== context.sn;
        state.context = context;

        if (!context.sn || !context.title) {
            state.loading = false;
            state.commentsLoading = false;
            state.subject = null;
            state.episodes = [];
            state.seasons = [];
            state.activeSeason = null;
            state.matchedEpisode = null;
            state.selectedEpisodeId = null;
            state.comments = [];
            render();
            return;
        }

        state.loading = true;
        state.errorMessage = '';
        render();

        try {
            const config = getBangumiConfig();
            const resolved = await resolveBangumiSubjectForContext(context, config);
            if (version !== state.loadVersion) {
                return;
            }
            state.offset = resolved.offset;
            if (!resolved.subjectId) {
                state.subject = null;
                state.episodes = [];
                state.seasons = [];
                state.activeSeason = null;
                state.matchedEpisode = null;
                state.selectedEpisodeId = null;
                state.comments = [];
                state.loading = false;
                render();
                return;
            }

            const result = await resolveBangumiEpisodeWithSeasons(context, resolved, {
                loadBundle: (id) => loadSubjectAndEpisodes(id, { forceReload: forceReloadSubject }),
                token: getAuthToken(),
                forceReloadRelations: forceReloadSubject
            });
            if (version !== state.loadVersion) {
                return;
            }
            const activeSeason = result.activeSeason;
            state.seasons = result.seasons;
            state.activeSeason = activeSeason;
            state.subject = activeSeason?.subject ?? null;
            state.episodes = activeSeason?.episodes ?? [];
            state.offset = result.offset;
            state.matchedEpisode = result.matchedEpisode;

            let targetEpisodeId = state.matchedEpisode?.episode?.id ?? null;
            if (keepSelectedEpisode && !snChanged && state.selectedEpisodeId) {
                const allEpisodes = state.seasons.length > 0
                    ? state.seasons.flatMap((season) => season.episodes || [])
                    : state.episodes;
                const stillExists = allEpisodes.some((item) => item?.episode?.id === state.selectedEpisodeId);
                if (stillExists) {
                    targetEpisodeId = state.selectedEpisodeId;
                }
            }
            state.selectedEpisodeId = targetEpisodeId;
            state.loading = false;
            await loadCommentsForEpisode(targetEpisodeId, version);
        } catch (error) {
            if (version !== state.loadVersion) {
                return;
            }
            state.loading = false;
            state.commentsLoading = false;
            state.errorMessage = error.message || '無法取得 Bangumi 條目資訊';
            render();
        }
    }

    async function checkApiStatus() {
        if (state.checkingApiStatus) {
            return;
        }
        state.checkingApiStatus = true;
        render();
        try {
            const result = await bangumiCheckApiStatus({ token: getAuthToken() });
            state.apiStatus = result;
            state.checkingApiStatus = false;
            if (result.ok && (state.errorMessage || !state.subject)) {
                if (state.selectedEpisodeId && state.subject) {
                    await loadCommentsForEpisode(state.selectedEpisodeId, ++state.loadVersion);
                } else {
                    await refresh({ forceReloadSubject: true });
                }
                return;
            }
        } finally {
            state.checkingApiStatus = false;
        }
        render();
    }

    async function handleReactionToggle(comment, value, reactionContainer) {
        const config = getBangumiConfig();
        if (!config.loggedIn || config.tokenInvalid) {
            showFloatingMessage('請先登入 Bangumi Token 才能使用表情回應', 2800);
            return;
        }
        if (state.pendingReactions.has(comment.id)) {
            return;
        }

        const currentActive = (comment.reactions || []).find((r) => (
            Array.isArray(r.users) && r.users.some((u) => isSameBangumiUser(u, config.user))
        ));
        const isRemoving = currentActive && Number(currentActive.value) === Number(value);
        const previousReactions = comment.reactions;

        state.pendingReactions.add(comment.id);
        comment.reactions = applyLocalReactionChange(previousReactions, {
            user: config.user,
            value,
            remove: Boolean(isRemoving)
        });
        renderReactionBar(comment, reactionContainer);

        try {
            if (isRemoving) {
                await bangumiUnlikeEpisodeComment(comment.id, config.token);
            } else {
                await bangumiLikeEpisodeComment(comment.id, value, config.token);
            }
        } catch (error) {
            comment.reactions = previousReactions;
            if (error instanceof BangumiApiError && error.status === 401) {
                GM_setValue(BANGUMI_STORAGE_KEYS.TOKEN_INVALID, true);
                window.dispatchEvent(new Event(BANGUMI_CONFIG_CHANGED_EVENT));
                showFloatingMessage('Bangumi Token 已失效，請在設定中重新輸入', 3200);
            } else if (error instanceof BangumiApiError && error.code === 'MISSING_SCOPE') {
                showFloatingMessage('目前的 Bangumi Token 缺少留言互動權限，請重新產生 Token', 3500);
            } else if (error instanceof BangumiApiError && error.status === 429) {
                showFloatingMessage('操作過於頻繁，請稍後再試', 2600);
            } else {
                showFloatingMessage(`表情回應失敗：${error.message || '未知錯誤'}`, 3000);
            }
        } finally {
            state.pendingReactions.delete(comment.id);
            renderReactionBar(comment, reactionContainer);
        }
    }

    function openReactionPicker(anchorBtn, comment, reactionContainer) {
        const config = getBangumiConfig();
        if (!config.loggedIn || config.tokenInvalid) {
            showFloatingMessage('請先登入 Bangumi Token 才能使用表情回應', 2800);
            openBangumiSettingsDialog(DEFAULT_SETTINGS);
            return;
        }

        if (openPickerEl && openPickerEl.dataset.commentId === String(comment.id)) {
            closeReactionPicker();
            return;
        }
        closeReactionPicker();

        const picker = document.createElement('div');
        picker.className = 'anigamerkit-bgm-reaction-picker';
        picker.dataset.commentId = String(comment.id);

        const activeReaction = (comment.reactions || []).find((r) => (
            Array.isArray(r.users) && r.users.some((u) => isSameBangumiUser(u, config.user))
        ));

        BANGUMI_EPISODE_REACTIONS.forEach((item) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'anigamerkit-bgm-reaction-option';
            if (activeReaction && Number(activeReaction.value) === item.value) {
                btn.classList.add('is-mine');
            }
            btn.title = `(${item.label})`;
            const smileUrl = getBangumiReactionSmileUrl(item.value);
            if (smileUrl) {
                const img = document.createElement('img');
                img.src = smileUrl;
                img.alt = item.label;
                img.loading = 'lazy';
                img.referrerPolicy = 'no-referrer';
                btn.appendChild(img);
            } else {
                btn.textContent = item.label;
            }
            btn.addEventListener('click', (event) => {
                event.stopPropagation();
                closeReactionPicker();
                handleReactionToggle(comment, item.value, reactionContainer);
            });
            picker.appendChild(btn);
        });

        anchorBtn.parentElement.appendChild(picker);
        openPickerEl = picker;
    }

    function renderReactionBar(comment, container) {
        container.replaceChildren();
        const config = getBangumiConfig();
        const isPending = state.pendingReactions.has(comment.id);
        const reactions = Array.isArray(comment.reactions) ? comment.reactions : [];

        reactions.forEach((reaction) => {
            const users = Array.isArray(reaction.users) ? reaction.users : [];
            if (users.length === 0) {
                return;
            }
            const isMine = config.loggedIn && !config.tokenInvalid
                && users.some((u) => isSameBangumiUser(u, config.user));

            const pill = document.createElement('button');
            pill.type = 'button';
            pill.className = 'anigamerkit-bgm-reaction-pill';
            if (isMine) {
                pill.classList.add('is-mine');
            }
            pill.disabled = isPending;

            const names = users.slice(0, 8).map((u) => u.nickname || u.username || `#${u.id}`).join('、');
            const suffix = users.length > 8 ? ` 等 ${users.length} 人` : '';
            const actionHint = !config.loggedIn || config.tokenInvalid
                ? '（登入 Bangumi 後可點擊貼貼）'
                : (isMine ? '（點擊取消貼貼）' : '（點擊貼貼）');
            pill.title = `${names}${suffix} ${actionHint}`;

            const smileUrl = getBangumiReactionSmileUrl(reaction.value);
            if (smileUrl) {
                const img = document.createElement('img');
                img.className = 'anigamerkit-bgm-reaction-img';
                img.src = smileUrl;
                img.alt = `#${reaction.value}`;
                img.loading = 'lazy';
                img.referrerPolicy = 'no-referrer';
                pill.appendChild(img);
            }

            const count = document.createElement('span');
            count.className = 'anigamerkit-bgm-reaction-count';
            count.textContent = String(users.length);
            pill.appendChild(count);

            pill.addEventListener('click', (event) => {
                event.stopPropagation();
                if (!config.loggedIn || config.tokenInvalid) {
                    showFloatingMessage('請先登入 Bangumi Token 才能使用表情回應', 2800);
                    return;
                }
                handleReactionToggle(comment, reaction.value, container);
            });

            container.appendChild(pill);
        });

        // "+" reaction picker trigger
        const addWrap = document.createElement('span');
        addWrap.className = 'anigamerkit-bgm-reaction-add-wrap';

        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'anigamerkit-bgm-reaction-add';
        addBtn.disabled = isPending;
        addBtn.textContent = '+';
        addBtn.title = (config.loggedIn && !config.tokenInvalid)
            ? '新增表情回應（貼貼）'
            : '登入 Bangumi 後可新增表情回應';
        addBtn.setAttribute('aria-label', '新增表情回應');
        addBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            openReactionPicker(addBtn, comment, container);
        });

        addWrap.appendChild(addBtn);
        container.appendChild(addWrap);
    }

    function createAvatarElement(user, isSmall = false) {
        const avatarUrl = toSafeBangumiHttpUrl(user?.avatar?.small || user?.avatar?.medium);
        const profileUrl = getBangumiUserProfileUrl(user);
        const wrapper = profileUrl ? document.createElement('a') : document.createElement('span');
        wrapper.className = `anigamerkit-bgm-avatar-wrap${isSmall ? ' is-small' : ''}`;
        if (profileUrl) {
            wrapper.href = profileUrl;
            wrapper.target = '_blank';
            wrapper.rel = 'noopener noreferrer';
        }

        if (avatarUrl) {
            const img = document.createElement('img');
            img.className = 'anigamerkit-bgm-avatar';
            img.src = avatarUrl;
            img.alt = user?.nickname || user?.username || 'Bangumi 使用者';
            img.loading = 'lazy';
            img.referrerPolicy = 'no-referrer';
            wrapper.appendChild(img);
        } else {
            const fallback = document.createElement('span');
            fallback.className = 'anigamerkit-bgm-avatar-fallback';
            fallback.textContent = String(user?.nickname || user?.username || '?').slice(0, 1).toUpperCase();
            wrapper.appendChild(fallback);
        }
        return wrapper;
    }

    function createReplyElement(reply) {
        const item = document.createElement('div');
        item.className = 'anigamerkit-bgm-reply-item';

        const body = document.createElement('div');
        body.className = 'anigamerkit-bgm-comment-body';

        const meta = document.createElement('div');
        meta.className = 'anigamerkit-bgm-comment-meta';

        const authorName = reply.user?.nickname || reply.user?.username || `使用者 #${reply.creatorID || '?'}`;
        const profileUrl = getBangumiUserProfileUrl(reply.user);
        const authorEl = profileUrl ? document.createElement('a') : document.createElement('span');
        authorEl.className = 'anigamerkit-bgm-author';
        authorEl.textContent = authorName;
        if (profileUrl) {
            authorEl.href = profileUrl;
            authorEl.target = '_blank';
            authorEl.rel = 'noopener noreferrer';
        }

        const timeEl = document.createElement('span');
        timeEl.className = 'anigamerkit-bgm-time';
        timeEl.textContent = formatBangumiCommentTime(reply.createdAt);

        meta.append(authorEl, timeEl);

        const content = document.createElement('div');
        content.className = 'anigamerkit-bgm-comment-content';
        content.appendChild(renderBangumiBbcode(reply.content));

        body.append(meta, content);
        item.append(createAvatarElement(reply.user, true), body);
        return item;
    }

    function createCommentElement(comment) {
        const card = document.createElement('article');
        card.className = 'anigamerkit-bgm-comment-item';

        const row = document.createElement('div');
        row.className = 'anigamerkit-bgm-comment-row';

        const body = document.createElement('div');
        body.className = 'anigamerkit-bgm-comment-body';

        const meta = document.createElement('div');
        meta.className = 'anigamerkit-bgm-comment-meta';

        const authorName = comment.user?.nickname || comment.user?.username || `使用者 #${comment.creatorID || '?'}`;
        const profileUrl = getBangumiUserProfileUrl(comment.user);
        const authorEl = profileUrl ? document.createElement('a') : document.createElement('span');
        authorEl.className = 'anigamerkit-bgm-author';
        authorEl.textContent = authorName;
        if (profileUrl) {
            authorEl.href = profileUrl;
            authorEl.target = '_blank';
            authorEl.rel = 'noopener noreferrer';
        }

        const rightMeta = document.createElement('div');
        rightMeta.className = 'anigamerkit-bgm-meta-right';

        const timeEl = document.createElement('span');
        timeEl.className = 'anigamerkit-bgm-time';
        timeEl.textContent = formatBangumiCommentTime(comment.createdAt);

        const floorEl = document.createElement('span');
        floorEl.className = 'anigamerkit-bgm-floor';
        floorEl.textContent = `#${comment.floor}`;

        rightMeta.append(timeEl, floorEl);
        meta.append(authorEl, rightMeta);

        const content = document.createElement('div');
        content.className = 'anigamerkit-bgm-comment-content';
        if (comment.isDeletedPlaceholder) {
            const deleted = document.createElement('span');
            deleted.className = 'anigamerkit-bgm-deleted';
            deleted.textContent = '[此留言已被刪除或隱藏]';
            content.appendChild(deleted);
        } else {
            content.appendChild(renderBangumiBbcode(comment.content));
        }

        body.append(meta, content);

        if (!comment.isDeletedPlaceholder) {
            const reactionBar = document.createElement('div');
            reactionBar.className = 'anigamerkit-bgm-reactions';
            renderReactionBar(comment, reactionBar);
            body.appendChild(reactionBar);
        }

        row.append(createAvatarElement(comment.user, false), body);
        card.appendChild(row);

        // Threaded replies
        if (Array.isArray(comment.replies) && comment.replies.length > 0) {
            const repliesWrap = document.createElement('div');
            repliesWrap.className = 'anigamerkit-bgm-replies';

            const isExpanded = state.expandedReplies.has(comment.id);
            const shownReplies = isExpanded
                ? comment.replies
                : comment.replies.slice(0, BANGUMI_REPLIES_PREVIEW_COUNT);

            shownReplies.forEach((reply) => {
                repliesWrap.appendChild(createReplyElement(reply));
            });

            if (comment.replies.length > BANGUMI_REPLIES_PREVIEW_COUNT) {
                const toggleBtn = document.createElement('button');
                toggleBtn.type = 'button';
                toggleBtn.className = 'anigamerkit-bgm-replies-toggle';
                const hiddenCount = comment.replies.length - BANGUMI_REPLIES_PREVIEW_COUNT;
                toggleBtn.textContent = isExpanded
                    ? '收合回覆'
                    : `展開其餘 ${hiddenCount} 則回覆`;
                toggleBtn.addEventListener('click', () => {
                    if (state.expandedReplies.has(comment.id)) {
                        state.expandedReplies.delete(comment.id);
                    } else {
                        state.expandedReplies.add(comment.id);
                    }
                    render();
                });
                repliesWrap.appendChild(toggleBtn);
            }

            card.appendChild(repliesWrap);
        }

        return card;
    }

    function createMatchEditor() {
        const box = document.createElement('div');
        box.className = 'anigamerkit-bgm-comments-matcher';

        const idRow = document.createElement('div');
        idRow.className = 'anigamerkit-bgm-row';

        const subjectInput = document.createElement('input');
        subjectInput.type = 'text';
        subjectInput.className = 'anigamerkit-bgm-input is-grow';
        subjectInput.placeholder = 'Bangumi 條目 ID 或網址（如 400602）';
        subjectInput.value = state.subject?.id ? String(state.subject.id) : '';

        const offsetInput = document.createElement('input');
        offsetInput.type = 'number';
        offsetInput.className = 'anigamerkit-bgm-input is-short';
        offsetInput.value = String(state.offset || 0);
        offsetInput.title = '集數位移（Offset）：例如動畫瘋第 13 集對應 Bangumi 第 1 集時填 -12';
        offsetInput.placeholder = '位移';

        const bindBtn = document.createElement('button');
        bindBtn.type = 'button';
        bindBtn.className = 'anigamerkit-bgm-btn';
        bindBtn.textContent = '套用';

        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'anigamerkit-bgm-btn is-secondary';
        resetBtn.textContent = '重設';

        const applySubjectBinding = async (subjectIdInput, offsetVal) => {
            const parsedId = parseBangumiSubjectIdInput(subjectIdInput);
            if (!parsedId) {
                showFloatingMessage('請輸入有效的 Bangumi 條目 ID 或網址', 2600);
                return;
            }
            const safeOffset = Number.isFinite(Number(offsetVal)) ? Math.trunc(Number(offsetVal)) : 0;
            const context = state.context || readCurrentAnimeContext();
            const bundle = await loadSubjectAndEpisodes(parsedId, { forceReload: true });
            if (context.animeKey) {
                saveBangumiSubjectMapping(context.animeKey, {
                    subjectId: parsedId,
                    offset: safeOffset,
                    title: bundle.subject?.name_cn || bundle.subject?.name || context.title,
                    manual: true
                });
            }
            state.showMatchEditor = false;
            state.subjectCache.clear();
            window.dispatchEvent(new CustomEvent(BANGUMI_MAPPING_CHANGED_EVENT, { detail: { source: 'comments' } }));
            showFloatingMessage(`已配對《${bundle.subject?.name_cn || bundle.subject?.name || parsedId}》`, 2200);
            await refresh({ forceReloadSubject: true });
        };

        bindBtn.addEventListener('click', async () => {
            bindBtn.disabled = true;
            try {
                await applySubjectBinding(subjectInput.value, offsetInput.value);
            } catch (error) {
                showFloatingMessage(`綁定失敗：${error.message || '未知錯誤'}`, 3000);
            } finally {
                bindBtn.disabled = false;
            }
        });

        resetBtn.addEventListener('click', async () => {
            const context = state.context || readCurrentAnimeContext();
            if (context.animeKey) {
                saveBangumiSubjectMapping(context.animeKey, null);
            }
            state.showMatchEditor = false;
            state.subjectCache.clear();
            window.dispatchEvent(new CustomEvent(BANGUMI_MAPPING_CHANGED_EVENT, { detail: { source: 'comments' } }));
            showFloatingMessage('已重設為自動配對', 2000);
            await refresh({ forceReloadSubject: true });
        });

        idRow.append(subjectInput, offsetInput, bindBtn, resetBtn);

        const searchRow = document.createElement('div');
        searchRow.className = 'anigamerkit-bgm-row';

        const searchInput = document.createElement('input');
        searchInput.type = 'text';
        searchInput.className = 'anigamerkit-bgm-input is-grow';
        searchInput.placeholder = '搜尋 Bangumi 動畫名稱（日文／簡體／繁體）';
        searchInput.value = state.context?.title || '';

        const searchBtn = document.createElement('button');
        searchBtn.type = 'button';
        searchBtn.className = 'anigamerkit-bgm-btn is-secondary';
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
                const results = await bangumiSearchSubjects(keyword, { token: getAuthToken(), limit: 6 });
                resultsBox.replaceChildren();
                if (results.length === 0) {
                    const empty = document.createElement('div');
                    empty.className = 'anigamerkit-bgm-muted';
                    empty.textContent = '找不到相符的條目，可嘗試用日文原名搜尋。';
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
                            await applySubjectBinding(item.id, offsetInput.value);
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
        box.append(idRow, searchRow, resultsBox);
        return box;
    }

    function render() {
        syncTheme();
        closeReactionPicker();
        panel.replaceChildren();

        const config = getBangumiConfig();
        let activeSeason = state.activeSeason;
        let activeEpisodeEntry = null;
        if (state.selectedEpisodeId && state.seasons.length > 0) {
            for (const season of state.seasons) {
                const found = (season.episodes || []).find((item) => item?.episode?.id === state.selectedEpisodeId);
                if (found) {
                    activeSeason = season;
                    activeEpisodeEntry = found;
                    break;
                }
            }
        }
        if (!activeEpisodeEntry) {
            activeEpisodeEntry = state.episodes.find((item) => item?.episode?.id === state.selectedEpisodeId)
                || state.matchedEpisode
                || null;
        }
        const activeSubject = activeSeason?.subject || state.subject;
        const activeEpisode = activeEpisodeEntry?.episode || null;
        const epDiscussionUrl = activeEpisode?.id
            ? `https://bgm.tv/ep/${encodeURIComponent(activeEpisode.id)}`
            : (activeSubject?.id ? `https://bgm.tv/subject/${encodeURIComponent(activeSubject.id)}` : null);

        // Top heading aligned with AniGamer's "留言板" heading
        const headingRow = document.createElement('div');
        headingRow.className = 'anigamerkit-bgm-comments-heading';

        const headingLeft = document.createElement('div');
        headingLeft.className = 'anigamerkit-bgm-comments-heading-left';

        const titleEl = document.createElement('span');
        titleEl.className = 'anigamerkit-bgm-comments-title';
        titleEl.textContent = 'Bangumi 討論';
        headingLeft.appendChild(titleEl);

        if (activeSubject) {
            const subjectName = activeSubject.name_cn || activeSubject.name || `#${activeSubject.id}`;
            const badgeLink = document.createElement('a');
            badgeLink.className = 'anigamerkit-bgm-comments-subject-link';
            badgeLink.href = epDiscussionUrl || `https://bgm.tv/subject/${encodeURIComponent(activeSubject.id)}`;
            badgeLink.target = '_blank';
            badgeLink.rel = 'noopener noreferrer';
            badgeLink.textContent = activeEpisode
                ? `${subjectName} · ${activeEpisode.type === BANGUMI_EPISODE_TYPE.SP ? 'SP' : 'EP'} ${activeEpisode.sort ?? activeEpisode.ep ?? '?'}`
                : subjectName;
            badgeLink.title = '前往 Bangumi 原頁面';
            headingLeft.appendChild(badgeLink);
        }

        const headingActions = document.createElement('div');
        headingActions.className = 'anigamerkit-bgm-comments-actions';

        if (epDiscussionUrl) {
            const postLink = document.createElement('a');
            postLink.className = 'anigamerkit-bgm-comments-action is-primary';
            postLink.href = activeEpisode?.id ? `${epDiscussionUrl}#reply_wrapper` : epDiscussionUrl;
            postLink.target = '_blank';
            postLink.rel = 'noopener noreferrer';
            postLink.textContent = '前往留言';
            postLink.title = '於 Bangumi 原集討論頁發表留言（需通過原站驗證）';
            headingActions.appendChild(postLink);
        }

        const refreshBtn = document.createElement('button');
        refreshBtn.type = 'button';
        refreshBtn.className = 'anigamerkit-bgm-comments-action';
        refreshBtn.textContent = '重整';
        refreshBtn.title = '重新載入 Bangumi 該集討論';
        refreshBtn.disabled = state.loading || state.commentsLoading;
        refreshBtn.addEventListener('click', () => {
            if (state.selectedEpisodeId) {
                loadCommentsForEpisode(state.selectedEpisodeId, ++state.loadVersion);
            } else {
                refresh({ forceReloadSubject: true });
            }
        });
        headingActions.appendChild(refreshBtn);

        const apiStatusBtn = document.createElement('button');
        apiStatusBtn.type = 'button';
        apiStatusBtn.className = 'anigamerkit-bgm-comments-action';
        apiStatusBtn.textContent = state.checkingApiStatus ? '檢查中…' : '檢查 API';
        apiStatusBtn.title = '即時檢查 Bangumi API 連線狀態（無須重新整理頁面）';
        apiStatusBtn.disabled = state.checkingApiStatus;
        apiStatusBtn.addEventListener('click', () => checkApiStatus());
        headingActions.appendChild(apiStatusBtn);

        const matchBtn = document.createElement('button');
        matchBtn.type = 'button';
        matchBtn.className = 'anigamerkit-bgm-comments-action';
        if (state.showMatchEditor) {
            matchBtn.classList.add('is-active');
        }
        matchBtn.textContent = '校正配對';
        matchBtn.addEventListener('click', () => {
            state.showMatchEditor = !state.showMatchEditor;
            render();
        });
        headingActions.appendChild(matchBtn);

        if (!config.loggedIn || config.tokenInvalid) {
            const loginBtn = document.createElement('button');
            loginBtn.type = 'button';
            loginBtn.className = 'anigamerkit-bgm-comments-action';
            loginBtn.textContent = config.tokenInvalid ? '重新登入' : '登入貼貼';
            loginBtn.title = '輸入 Bangumi Access Token 以啟用表情回應（貼貼）';
            loginBtn.addEventListener('click', () => openBangumiSettingsDialog(DEFAULT_SETTINGS));
            headingActions.appendChild(loginBtn);
        }

        headingRow.append(headingLeft, headingActions);
        panel.appendChild(headingRow);

        // Card container matching AniGamer's elevated comment box
        const card = document.createElement('div');
        card.className = 'anigamerkit-bgm-comments-card';

        // Sub-header bar (count + episode selector + sort selector)
        const subBar = document.createElement('div');
        subBar.className = 'anigamerkit-bgm-comments-subbar';

        const countEl = document.createElement('span');
        countEl.className = 'anigamerkit-bgm-comments-count';
        if (state.loading) {
            countEl.textContent = '正在配對 Bangumi 條目…';
        } else if (state.commentsLoading) {
            countEl.textContent = '載入討論中…';
        } else if (activeEpisode) {
            const replyTotal = state.comments.reduce((sum, c) => sum + (c.replies?.length || 0), 0);
            countEl.textContent = replyTotal > 0
                ? `${state.comments.length} 則討論 · ${replyTotal} 則回覆`
                : `${state.comments.length} 則討論`;
        } else if (state.subject) {
            countEl.textContent = '請選擇對應集數';
        } else {
            countEl.textContent = '尚未配對條目';
        }

        const controls = document.createElement('div');
        controls.className = 'anigamerkit-bgm-comments-controls';

        const hasAnyEpisodes = state.seasons.length > 1
            ? state.seasons.some((season) => (season.episodes || []).length > 0)
            : state.episodes.length > 0;

        if (hasAnyEpisodes) {
            const epSelect = document.createElement('select');
            epSelect.className = 'anigamerkit-bgm-comments-select';
            epSelect.setAttribute('aria-label', '選擇 Bangumi 集數');

            if (!state.selectedEpisodeId) {
                const placeholder = document.createElement('option');
                placeholder.value = '';
                placeholder.textContent = '選擇集數…';
                epSelect.appendChild(placeholder);
            }

            if (state.seasons.length > 1) {
                state.seasons.forEach((season) => {
                    const group = document.createElement('optgroup');
                    const sName = season.subject?.name_cn || season.subject?.name || `#${season.subject?.id || ''}`;
                    group.label = `第 ${season.seasonIndex + 1} 季 · ${sName}`;
                    (season.episodes || []).forEach((entry) => {
                        const ep = entry?.episode;
                        if (!ep?.id) {
                            return;
                        }
                        const opt = document.createElement('option');
                        opt.value = String(ep.id);
                        opt.textContent = getBangumiEpisodeLabel(ep, season.autoOffset);
                        opt.selected = ep.id === state.selectedEpisodeId;
                        group.appendChild(opt);
                    });
                    if (group.children.length > 0) {
                        epSelect.appendChild(group);
                    }
                });
            } else {
                state.episodes.forEach((entry) => {
                    const ep = entry?.episode;
                    if (!ep?.id) {
                        return;
                    }
                    const opt = document.createElement('option');
                    opt.value = String(ep.id);
                    opt.textContent = getBangumiEpisodeLabel(ep, state.offset);
                    opt.selected = ep.id === state.selectedEpisodeId;
                    epSelect.appendChild(opt);
                });
            }

            epSelect.addEventListener('change', () => {
                const chosenId = Number(epSelect.value);
                if (Number.isSafeInteger(chosenId) && chosenId > 0) {
                    state.selectedEpisodeId = chosenId;
                    loadCommentsForEpisode(chosenId, ++state.loadVersion);
                }
            });
            controls.appendChild(epSelect);
        }

        const sortSelect = document.createElement('select');
        sortSelect.className = 'anigamerkit-bgm-comments-select';
        sortSelect.setAttribute('aria-label', '排序方式');
        [
            { value: 'popular', label: '熱門排序' },
            { value: 'newest', label: '最新排序' },
            { value: 'oldest', label: '最早排序' }
        ].forEach((optDef) => {
            const opt = document.createElement('option');
            opt.value = optDef.value;
            opt.textContent = optDef.label;
            opt.selected = state.sortBy === optDef.value;
            sortSelect.appendChild(opt);
        });
        sortSelect.addEventListener('change', () => {
            state.sortBy = sortSelect.value;
            state.visibleCount = BANGUMI_COMMENTS_PAGE_SIZE;
            render();
        });
        controls.appendChild(sortSelect);

        subBar.append(countEl, controls);
        card.appendChild(subBar);

        if (state.apiStatus) {
            const formatted = formatBangumiApiStatusResult(state.apiStatus);
            const timeText = typeof formatStatusCheckTime === 'function'
                ? formatStatusCheckTime(state.apiStatus.checkedAt)
                : '';
            const statusBar = document.createElement('div');
            statusBar.className = `anigamerkit-bgm-comments-api-status is-${formatted.level}`;

            const statusText = document.createElement('span');
            statusText.textContent = timeText ? `${formatted.summary} · ${timeText}` : formatted.summary;

            const dismissBtn = document.createElement('button');
            dismissBtn.type = 'button';
            dismissBtn.className = 'anigamerkit-bgm-comments-api-dismiss';
            dismissBtn.setAttribute('aria-label', '關閉 API 狀態提示');
            dismissBtn.textContent = '×';
            dismissBtn.addEventListener('click', () => {
                state.apiStatus = null;
                render();
            });

            statusBar.append(statusText, dismissBtn);
            card.appendChild(statusBar);
        }

        if (state.showMatchEditor) {
            card.appendChild(createMatchEditor());
        }

        const body = document.createElement('div');
        body.className = 'anigamerkit-bgm-comments-list';

        if (state.loading || state.commentsLoading) {
            const loadingMsg = document.createElement('div');
            loadingMsg.className = 'anigamerkit-bgm-comments-empty';
            loadingMsg.textContent = state.loading ? '正在尋找對應的 Bangumi 作品與集數…' : '正在載入單集討論…';
            body.appendChild(loadingMsg);
        } else if (state.errorMessage) {
            const errBox = document.createElement('div');
            errBox.className = 'anigamerkit-bgm-comments-empty is-error';
            errBox.textContent = `載入失敗：${state.errorMessage}`;
            body.appendChild(errBox);
        } else if (!state.subject) {
            const unmatched = document.createElement('div');
            unmatched.className = 'anigamerkit-bgm-comments-empty';
            unmatched.textContent = '無法自動配對這部動畫的 Bangumi 條目，請點擊上方「校正配對」手動搜尋或輸入條目 ID。';
            body.appendChild(unmatched);
        } else if (!activeEpisode) {
            const noEp = document.createElement('div');
            noEp.className = 'anigamerkit-bgm-comments-empty';
            noEp.textContent = '已配對作品，但無法自動對應本集（可能為特別篇或分季位移）。請從上方選單直接挑選集數，或點擊「校正配對」設定集數位移。';
            body.appendChild(noEp);
        } else if (state.comments.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'anigamerkit-bgm-comments-empty';
            empty.textContent = '這一集在 Bangumi 目前還沒有討論，點擊上方「前往留言」搶先發表第一則！';
            body.appendChild(empty);
        } else {
            const sorted = sortBangumiComments(state.comments, state.sortBy);
            const shown = sorted.slice(0, state.visibleCount);
            shown.forEach((comment) => {
                body.appendChild(createCommentElement(comment));
            });

            if (sorted.length > state.visibleCount) {
                const moreBtn = document.createElement('button');
                moreBtn.type = 'button';
                moreBtn.className = 'anigamerkit-bgm-comments-more';
                const remaining = sorted.length - state.visibleCount;
                moreBtn.textContent = `載入更多討論（還有 ${remaining} 則）`;
                moreBtn.addEventListener('click', () => {
                    state.visibleCount += BANGUMI_COMMENTS_PAGE_SIZE;
                    render();
                });
                body.appendChild(moreBtn);
            }
        }

        card.appendChild(body);
        panel.appendChild(card);
    }

    function start() {
        syncTheme();

        document.addEventListener('click', closeReactionPicker);
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                closeReactionPicker();
            }
        });

        if (document.documentElement && typeof MutationObserver === 'function') {
            const themeObserver = new MutationObserver(syncTheme);
            themeObserver.observe(document.documentElement, {
                attributes: true,
                attributeFilter: ['data-theme']
            });
        }

        let lastSn = getCurrentVideoSn();
        let lastTitle = document.querySelector('.anime_name h1')?.textContent?.trim() || '';
        const checkEpisodeChange = () => {
            const currentSn = getCurrentVideoSn();
            const currentTitle = document.querySelector('.anime_name h1')?.textContent?.trim() || '';
            if (currentSn && (currentSn !== lastSn || (currentTitle && currentTitle !== lastTitle))) {
                lastSn = currentSn;
                lastTitle = currentTitle;
                refresh();
            }
        };

        waitForElement('.anime_name h1', BANGUMI_COMMENTS_WAIT_TIMEOUT).then((heading) => {
            if (heading) {
                lastTitle = heading.textContent?.trim() || '';
                const observer = new MutationObserver(checkEpisodeChange);
                observer.observe(heading, { childList: true, characterData: true, subtree: true });
            }
            refresh();
        });

        window.addEventListener('popstate', checkEpisodeChange);
        window.addEventListener(BANGUMI_CONFIG_CHANGED_EVENT, () => {
            state.subjectCache.clear();
            refresh({ forceReloadSubject: true, keepSelectedEpisode: true });
        });
        window.addEventListener(BANGUMI_MAPPING_CHANGED_EVENT, (event) => {
            if (event?.detail?.source === 'comments') {
                return;
            }
            state.subjectCache.clear();
            refresh({ forceReloadSubject: true });
        });
    }

    return {
        start,
        refresh
    };
}

/**
 * Initialize the Bangumi episode discussion board next to AniGamer's comment board on animeVideo.php.
 * Runs independently of Bangumi watch-progress sync and works anonymously for reading.
 * @param {Object} DEFAULT_SETTINGS
 **/
function initializeBangumiComments(DEFAULT_SETTINGS) {
    if (!GM_getValue('enableBangumiComments', DEFAULT_SETTINGS.enableBangumiComments)) {
        return null;
    }
    if (window.location?.pathname !== '/animeVideo.php') {
        return null;
    }
    if (activeBangumiCommentsController) {
        return activeBangumiCommentsController;
    }

    Promise.all([
        waitForElement('.container-player.commend-title', BANGUMI_COMMENTS_WAIT_TIMEOUT),
        waitForElement('#w-post-box', BANGUMI_COMMENTS_WAIT_TIMEOUT)
    ]).then(([commendTitle, postBox]) => {
        if (!commendTitle || !postBox) {
            return;
        }
        const panel = mountBangumiCommentsLayout(commendTitle, postBox);
        if (!panel || activeBangumiCommentsController) {
            return;
        }
        activeBangumiCommentsController = createBangumiCommentsController(panel, DEFAULT_SETTINGS);
        activeBangumiCommentsController.start();
    });

    return null;
}
