import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

class TestEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.bubbles = Boolean(options.bubbles);
  }
}

async function loadFunctions(file, names, context = {}) {
  const source = await readFile(path.join(projectRoot, file), 'utf8');
  const sandbox = {
    console: { log() {}, error() {} },
    Event: TestEvent,
    URL,
    ...context
  };

  vm.runInNewContext(
    `${source}\nglobalThis.__test = { ${names.join(', ')} };`,
    sandbox,
    { filename: file }
  );

  return sandbox.__test;
}

test('URL routing uses pathname and search parameters', async () => {
  const { getPageType } = await loadFunctions('utils.js', ['getPageType']);
  const cases = [
    ['https://ani.gamer.com.tw/', 'home'],
    ['https://ani.gamer.com.tw/?from=test', 'home'],
    ['https://ani.gamer.com.tw/animeVideo.php?foo=bar&sn=123', 'video'],
    ['https://ani.gamer.com.tw/party.php?sn=123', 'video'],
    ['https://ani.gamer.com.tw/animePay2.php?other=1&itemSn=456', 'payment'],
    ['https://ani.gamer.com.tw/animeVideo.php?sn=invalid', 'unknown']
  ];

  for (const [url, expected] of cases) {
    assert.equal(getPageType(new URL(url)), expected);
  }
});

test('sendDanmuku reports failure without required DOM elements', async () => {
  const document = { querySelector: () => null };
  const { sendDanmuku } = await loadFunctions('danmuku.js', ['sendDanmuku'], { document });

  assert.equal(sendDanmuku('hello', false), false);
});

test('sendDanmuku sends content when required DOM elements exist', async () => {
  const danmuInput = { value: '' };
  let clickCount = 0;
  const document = {
    querySelector(selector) {
      if (selector === '#danmutxt') return danmuInput;
      if (selector === '.danmu-send_btn') return { click: () => { clickCount += 1; } };
      return null;
    }
  };
  const { sendDanmuku } = await loadFunctions('danmuku.js', ['sendDanmuku'], { document });

  assert.equal(sendDanmuku('hello', false), true);
  assert.equal(danmuInput.value, 'hello');
  assert.equal(clickCount, 1);
});

test('payment checkboxes emit a bubbling change event', async () => {
  const events = [];
  const checkbox = {
    checked: false,
    dispatchEvent(event) {
      events.push(event);
    }
  };
  const document = {
    querySelector: () => null,
    querySelectorAll: () => [checkbox]
  };
  const { autoInputPaymentInfo } = await loadFunctions(
    'utils.js',
    ['autoInputPaymentInfo'],
    { document }
  );

  autoInputPaymentInfo();

  assert.equal(checkbox.checked, true);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'change');
  assert.equal(events[0].bubbles, true);
});

test('floating video visibility uses height instead of area', async () => {
  const { getVisibleHeightRatio } = await loadFunctions(
    'floating_video.js',
    ['getVisibleHeightRatio']
  );

  assert.equal(getVisibleHeightRatio({
    intersectionRect: { height: 40 },
    boundingClientRect: { height: 100 }
  }), 0.4);
  assert.equal(getVisibleHeightRatio({
    intersectionRect: { height: 120 },
    boundingClientRect: { height: 100 }
  }), 1);
  assert.equal(getVisibleHeightRatio({
    intersectionRect: { height: 0 },
    boundingClientRect: { height: 0 }
  }), 0);
});

test('floating video uses 50/60 percent hysteresis', async () => {
  const { shouldFloatVideo } = await loadFunctions(
    'floating_video.js',
    ['shouldFloatVideo']
  );

  assert.equal(shouldFloatVideo(false, 0.49, true, false), true);
  assert.equal(shouldFloatVideo(false, 0.5, true, false), false);
  assert.equal(shouldFloatVideo(true, 0.59, true, false), true);
  assert.equal(shouldFloatVideo(true, 0.6, true, false), false);
  assert.equal(shouldFloatVideo(false, 0.2, false, false), false);
  assert.equal(shouldFloatVideo(true, 0.2, false, false), true);
  assert.equal(shouldFloatVideo(true, 0.2, true, true), false);
});

test('floating video dragging stays inside the viewport', async () => {
  const { getDraggedFloatingRect } = await loadFunctions(
    'floating_video.js',
    ['getDraggedFloatingRect']
  );
  const startRect = { left: 100, top: 80, width: 400, height: 225 };

  assert.deepEqual(
    { ...getDraggedFloatingRect(startRect, 1000, 1000, 1000, 700) },
    { left: 600, top: 475, width: 400, height: 225 }
  );
  assert.deepEqual(
    { ...getDraggedFloatingRect(startRect, -1000, -1000, 1000, 700) },
    { left: 0, top: 0, width: 400, height: 225 }
  );
});

test('floating video width is a viewport percentage with a locked aspect ratio', async () => {
  const { getFloatingSize } = await loadFunctions('floating_video.js', ['getFloatingSize']);
  const near = (actual, expected) => assert.ok(
    Math.abs(actual - expected) < 1e-6,
    `${actual} is not close to ${expected}`
  );

  assert.deepEqual({ ...getFloatingSize(30, 16 / 9, 1000, 800) }, { width: 300, height: 168.75 });
  // Invalid setting falls back to the 30% default
  assert.deepEqual({ ...getFloatingSize('abc', 16 / 9, 1000, 800) }, { width: 300, height: 168.75 });
  // Never smaller than the minimum width
  assert.deepEqual({ ...getFloatingSize(30, 16 / 9, 600, 800) }, { width: 240, height: 135 });

  // Too tall for a short window: shrinks and keeps 16:9 so it stays above the settings button
  const short = getFloatingSize(100, 16 / 9, 1000, 400);
  near(short.height, 400 - 72 - 20);
  near(short.width / short.height, 16 / 9);
});

test('floating video can resize from all four corners', async () => {
  const { getResizedFloatingRect } = await loadFunctions(
    'floating_video.js',
    ['getResizedFloatingRect']
  );
  const startRect = { left: 100, top: 100, width: 400, height: 225 };
  const resize = (deltaX, deltaY, direction) => ({
    ...getResizedFloatingRect(startRect, deltaX, deltaY, direction, 1000, 700)
  });

  assert.deepEqual(resize(50, 25, 'se'), { left: 100, top: 100, width: 450, height: 253.125 });
  assert.deepEqual(resize(-50, 25, 'sw'), { left: 50, top: 100, width: 450, height: 253.125 });
  assert.deepEqual(resize(50, -25, 'ne'), { left: 100, top: 71.875, width: 450, height: 253.125 });
  assert.deepEqual(resize(-50, -25, 'nw'), { left: 50, top: 71.875, width: 450, height: 253.125 });

  // Vertical drag drives the size when it moved further, ratio stays 16:9
  const tall = resize(10, 100, 'se');
  assert.ok(Math.abs(tall.height - 325) < 1e-6);
  assert.ok(Math.abs(tall.width / tall.height - 16 / 9) < 1e-6);

  // Clamped to the viewport and to the minimum size
  assert.deepEqual(resize(1000, 1000, 'se'), { left: 100, top: 100, width: 900, height: 506.25 });
  assert.deepEqual(resize(-1000, 0, 'se'), { left: 100, top: 100, width: 240, height: 135 });
});

test('floating video excludes existing controls from dragging', async () => {
  const { isFloatingVideoInteractiveTarget } = await loadFunctions(
    'floating_video.js',
    ['isFloatingVideoInteractiveTarget']
  );

  assert.equal(isFloatingVideoInteractiveTarget({ closest: () => ({}) }), true);
  assert.equal(isFloatingVideoInteractiveTarget({ closest: () => null }), false);
  assert.equal(isFloatingVideoInteractiveTarget(null), false);
});

test('settings schema includes every persisted option', async () => {
  const { SETTINGS_SCHEMA } = await loadFunctions('user_settings.js', ['SETTINGS_SCHEMA']);

  assert.deepEqual(
    Array.from(SETTINGS_SCHEMA, (setting) => setting.key),
    [
      'autoExpandMenu',
      'showVideoPoster',
      'enableFloatingVideo',
      'enableCenteredDanmukuBox',
      'enableSkipVideo',
      'enableAutoInputPaymentInfo',
      'enableBangumiSync',
      'enableBangumiComments'
    ]
  );
});

test('package version matches userscript metadata', async () => {
  const packageJson = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8'));
  const userscript = await readFile(path.join(projectRoot, 'anigamer_kits.user.js'), 'utf8');
  const userscriptVersion = userscript.match(/^\/\/\s+@version\s+(.+)$/m)?.[1];

  assert.equal(userscriptVersion, packageJson.version);
});

test('source and bundled metadata contain no @require directives', async () => {
  const source = await readFile(path.join(projectRoot, 'anigamer_kits.user.js'), 'utf8');
  const bundled = await readFile(path.join(projectRoot, 'dist', 'anigamer_kits.user.js'), 'utf8');

  assert.doesNotMatch(source, /^\/\/\s+@require\s+/m);
  assert.doesNotMatch(bundled, /^\/\/\s+@require\s+/m);
});

test('bundled userscript includes the floating video module', async () => {
  const bundled = await readFile(path.join(projectRoot, 'dist', 'anigamer_kits.user.js'), 'utf8');

  assert.match(bundled, /function initializeFloatingVideo\(/);
});

test('skipVideo needs Shift + 1 and ignores other modifiers and text fields', async () => {
  const video = { duration: 1400, currentTime: 100 };
  const document = { querySelector: () => video };
  const { skipVideo } = await loadFunctions('utils.js', ['skipVideo'], { document });
  const keyEvent = (extra) => ({
    key: '!',
    code: 'Digit1',
    shiftKey: true,
    target: { tagName: 'DIV' },
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() {},
    ...extra
  });

  skipVideo(keyEvent({ ctrlKey: true }), 89);
  skipVideo(keyEvent({ metaKey: true }), 89);
  skipVideo(keyEvent({ target: { tagName: 'TEXTAREA' } }), 89);
  // Plain 1 no longer skips
  skipVideo(keyEvent({ key: '1', shiftKey: false }), 89);
  skipVideo(keyEvent({ key: '!', code: 'Numpad1' }), 89);
  assert.equal(video.currentTime, 100);

  skipVideo(keyEvent(), 89);
  assert.equal(video.currentTime, 189);
});

test('dark theme cookie treats "0" and missing as disabled', async () => {
  const { isCookieFlagEnabled } = await loadFunctions('utils.js', ['isCookieFlagEnabled']);

  assert.equal(isCookieFlagEnabled(null), false);
  assert.equal(isCookieFlagEnabled('0'), false);
  assert.equal(isCookieFlagEnabled('false'), false);
  assert.equal(isCookieFlagEnabled('1'), true);
});

test('getPosterUrl prefers the video poster, then data-video-poster, then JSON-LD', async () => {
  const posterDocument = ({ videoPoster = null, dataPoster = null, ldJson = [] } = {}) => ({
    querySelector(selector) {
      if (selector === '#ani_video_html5_api') {
        return { getAttribute: (name) => (name === 'poster' ? videoPoster : null) };
      }
      return selector === '#video-container' && dataPoster
        ? { dataset: { videoPoster: dataPoster } }
        : null;
    },
    querySelectorAll: () => ldJson.map((textContent) => ({ textContent }))
  });
  const load = async (document) => (await loadFunctions(
    'poster_menu.js',
    ['getPosterUrl'],
    { document }
  )).getPosterUrl();

  assert.equal(
    await load(posterDocument({
      dataPoster: 'https://p2.bahamut.com.tw/a.jpg',
      ldJson: ['{"@type":"VideoObject","thumbnailUrl":"https://p2.bahamut.com.tw/b.jpg"}']
    })),
    'https://p2.bahamut.com.tw/a.jpg'
  );
  // After an in-page episode switch only the <video> poster is up to date
  assert.equal(
    await load(posterDocument({
      videoPoster: 'https://p2.bahamut.com.tw/next.jpg',
      dataPoster: 'https://p2.bahamut.com.tw/a.jpg'
    })),
    'https://p2.bahamut.com.tw/next.jpg'
  );
  // Malformed block is skipped, VideoObject inside an array is found
  assert.equal(
    await load(posterDocument({
      ldJson: ['{not json', '[{"@type":"BreadcrumbList"},{"@type":"VideoObject","thumbnailUrl":["https://p2.bahamut.com.tw/c.jpg"]}]']
    })),
    'https://p2.bahamut.com.tw/c.jpg'
  );
  // VideoObject nested in @graph
  assert.equal(
    await load(posterDocument({
      ldJson: ['{"@graph":[{"@type":["VideoObject"],"thumbnailUrl":"https://p2.bahamut.com.tw/d.jpg"}]}']
    })),
    'https://p2.bahamut.com.tw/d.jpg'
  );
  assert.equal(await load(posterDocument()), null);
});

test('canCaptureVideoFrame only allows a started, non-ad frame without the episode poster', async () => {
  const { canCaptureVideoFrame } = await loadFunctions('poster_menu.js', ['canCaptureVideoFrame']);
  const makeVideo = ({ classes = ['vjs-has-started'], readyState = 4, videoWidth = 1920, posterShown = false } = {}) => {
    const player = {
      classList: { contains: (name) => classes.includes(name) },
      querySelector: () => (posterShown ? { hidden: false } : { hidden: true })
    };
    return { readyState, videoWidth, videoHeight: 1080, closest: () => player };
  };

  assert.equal(canCaptureVideoFrame(null), false);
  assert.equal(canCaptureVideoFrame(makeVideo()), true);
  // Not started yet: offer the poster only
  assert.equal(canCaptureVideoFrame(makeVideo({ classes: [] })), false);
  assert.equal(canCaptureVideoFrame(makeVideo({ readyState: 1 })), false);
  assert.equal(canCaptureVideoFrame(makeVideo({ videoWidth: 0 })), false);
  assert.equal(
    canCaptureVideoFrame(makeVideo({ classes: ['vjs-has-started', 'vjs-anigamer-m3u8-ad-playing'] })),
    false
  );
  // Switched episode, new one not playing yet
  assert.equal(canCaptureVideoFrame(makeVideo({ posterShown: true })), false);
});

test('release notes group conventional commits and skip release bumps', async () => {
  const { formatReleaseNotes } = await import('../scripts/release-notes.mjs');
  const notes = formatReleaseNotes([
    { hash: 'c'.repeat(40), subject: 'chore(release): v1.3.0', body: '' },
    { hash: 'b'.repeat(40), subject: 'fix(danmuku): keep focus', body: 'Details here.\n\nCo-Authored-By: Someone <x@example.com>' },
    { hash: 'a'.repeat(40), subject: 'feat!: new menu', body: '' },
    { hash: 'd'.repeat(40), subject: 'Tweak things', body: '' }
  ]);

  assert.match(notes, /## ✨ feat\n\n- \*\*BREAKING\*\* new menu \(aaaaaaa\)/);
  assert.match(notes, /## 🐛 fix\n\n- \*\*danmuku:\*\* keep focus \(bbbbbbb\)\n\n  Details here\./);
  assert.match(notes, /## 🔧 other\n\n- Tweak things \(ddddddd\)/);
  assert.doesNotMatch(notes, /v1\.3\.0|Co-Authored-By/);
  assert.equal(formatReleaseNotes([]), '');
});

test('continuous play acts on the quiz first, then the end-of-episode mask', async () => {
  const { getContinuousPlayAction } = await loadFunctions('player_toolbar.js', ['getContinuousPlayAction']);

  assert.equal(getContinuousPlayAction({ quizOpen: true, maskVisible: true, hasNextEpisode: true }), 'skip-quiz');
  assert.equal(getContinuousPlayAction({ quizOpen: false, maskVisible: false, hasNextEpisode: true }), null);
  assert.equal(getContinuousPlayAction({ quizOpen: false, maskVisible: true, hasNextEpisode: true }), 'next');
  assert.equal(getContinuousPlayAction({ quizOpen: false, maskVisible: true, hasNextEpisode: false }), 'end');
});

test('only marathon wraps from the last episode to the first one', async () => {
  const { getFollowingEpisodeSn } = await loadFunctions('player_toolbar.js', ['getFollowingEpisodeSn']);
  const sns = ['1', '2', '3'];

  assert.equal(getFollowingEpisodeSn(sns, '1', false), '2');
  assert.equal(getFollowingEpisodeSn(sns, '1', true), '2');
  assert.equal(getFollowingEpisodeSn(sns, '3', false), null);
  assert.equal(getFollowingEpisodeSn(sns, '3', true), '1');
  assert.equal(getFollowingEpisodeSn(sns, '9', true), '1');
  assert.equal(getFollowingEpisodeSn(['1'], '1', true), null);
  assert.equal(getFollowingEpisodeSn([], '1', true), null);
});

test('quiz answer result reports wrong answers, errors and the gift', async () => {
  class DOMParser {
    parseFromString(html) {
      return { body: { textContent: html.replace(/<[^>]*>/g, '') } };
    }
  }
  const { getQuizAnswerResult } = await loadFunctions('daily_quiz.js', ['getQuizAnswerResult'], { DOMParser });

  assert.deepEqual({ ...getQuizAnswerResult({ error: 1, msg: '答題錯誤' }) }, {
    correct: false,
    message: '很遺憾答錯囉！一天僅限答題一次，明天再接再厲！',
    attemptUsed: true
  });
  assert.deepEqual({ ...getQuizAnswerResult({ error: 1, msg: '今日已經答過題目了' }) }, {
    correct: false,
    message: '今日已經答過題目了',
    attemptUsed: true
  });
  assert.deepEqual({ ...getQuizAnswerResult({ error: 1, msg: '很抱歉！本題目已超過時效！' }) }, {
    correct: false,
    message: '很抱歉！本題目已超過時效！',
    attemptUsed: false
  });
  assert.deepEqual({ ...getQuizAnswerResult({ error: 1, msg: '<b>錯誤</b>' }) }, {
    correct: false,
    message: '錯誤',
    attemptUsed: false
  });
  assert.deepEqual({ ...getQuizAnswerResult({}) }, {
    correct: false,
    message: '答題失敗',
    attemptUsed: false
  });
  assert.deepEqual({ ...getQuizAnswerResult({ ok: 1 }) }, {
    correct: true,
    message: '恭喜答對！',
    attemptUsed: true
  });
  assert.deepEqual({ ...getQuizAnswerResult({ gift: '<b>巴幣 10</b>' }) }, {
    correct: true,
    message: '恭喜答對！巴幣 10',
    attemptUsed: true
  });
});

test('buildQuizAiSearchUrl builds a Google AI Mode query with game, question and options', async () => {
  class DOMParser {
    parseFromString(html) {
      return { body: { textContent: html.replace(/<[^>]*>/g, '') } };
    }
  }
  const { buildQuizAiSearchUrl } = await loadFunctions('daily_quiz.js', ['buildQuizAiSearchUrl'], { DOMParser });

  const searchUrl = new URL(buildQuizAiSearchUrl({
    game: '<b>灌籃高手</b>',
    question: '流川楓的號碼是下列何者？',
    a1: '7',
    a2: '11',
    a3: '23',
    a4: '59'
  }));

  assert.equal(`${searchUrl.origin}${searchUrl.pathname}`, 'https://www.google.com/search');
  assert.equal(searchUrl.searchParams.get('udm'), '50');
  assert.equal(
    searchUrl.searchParams.get('q'),
    '作品：灌籃高手 流川楓的號碼是下列何者？ 選項：1. 7 2. 11 3. 23 4. 59'
  );
});

test('openQuizAiSearchTab falls back safely when GM_openInTab is unavailable and userscript grants it', async () => {
  const { openQuizAiSearchTab } = await loadFunctions('daily_quiz.js', ['openQuizAiSearchTab']);
  assert.equal(openQuizAiSearchTab('https://www.google.com/search?udm=50&q=test'), false);

  const { openQuizAiSearchTab: openWithError } = await loadFunctions(
    'daily_quiz.js',
    ['openQuizAiSearchTab'],
    { GM_openInTab: () => { throw new Error('blocked'); } }
  );
  assert.equal(openWithError('https://www.google.com/search?udm=50&q=test'), false);

  const entrySource = await readFile(path.join(projectRoot, 'anigamer_kits.user.js'), 'utf8');
  assert.match(entrySource, /^\/\/\s+@grant\s+GM_openInTab$/m);
});

test('daily quiz allows answering only once, links to Google AI Mode, and hides button after answering', async () => {
  class DOMParser {
    parseFromString(html) {
      return { body: { textContent: html.replace(/<[^>]*>/g, '') } };
    }
  }
  class FakeFormData {
    constructor() { this.entries = []; }
    append(key, value) { this.entries.push([key, value]); }
  }
  const makeEl = (tag) => {
    const classes = new Set();
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      hidden: false,
      disabled: false,
      children: [],
      classList: {
        add: (c) => classes.add(c),
        toggle: (c, force) => (force ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c)
      },
      addEventListener(type, fn) {
        listeners.set(type, [...(listeners.get(type) ?? []), fn]);
      },
      dispatch(type, event) {
        for (const fn of listeners.get(type) ?? []) fn(event);
      },
      append(...nodes) { this.children.push(...nodes); },
      appendChild(node) { this.children.push(node); return node; },
      replaceChildren(...nodes) { this.children = [...nodes]; },
      showModal() { this.open = true; },
      close() { this.open = false; this.dispatch('close'); },
      remove() { this.removed = true; }
    };
    return el;
  };

  let dialog = null;
  const triggerButton = makeEl('button');
  const document = {
    createElement: (tag) => {
      const el = makeEl(tag);
      if (tag === 'dialog') dialog = el;
      return el;
    },
    getElementById: () => triggerButton,
    body: { appendChild: () => {} }
  };

  const store = new Map();
  const openedTabs = [];
  let fetchCalls = 0;
  let resolveFetch;
  const fetch = () => {
    fetchCalls += 1;
    return new Promise((resolve) => {
      resolveFetch = () => resolve({
        ok: true,
        json: async () => ({ error: 1, msg: '答題錯誤' })
      });
    });
  };

  const { showDailyQuizDialog } = await loadFunctions(
    'daily_quiz.js',
    ['showDailyQuizDialog'],
    {
      DOMParser,
      FormData: FakeFormData,
      document,
      fetch,
      GM_getValue: (key, fallback) => (store.has(key) ? store.get(key) : fallback),
      GM_setValue: (key, value) => store.set(key, value),
      GM_openInTab: (url, options) => openedTabs.push({ url, options: { ...options } }),
      getCookie: () => null,
      isCookieFlagEnabled: () => false
    }
  );

  showDailyQuizDialog({
    game: 'Test',
    question: 'Q?',
    userid: 'tester',
    a1: 'A',
    a2: 'B',
    a3: 'C',
    a4: 'D',
    token: 'tok'
  }, triggerButton);

  const aiLinkEl = dialog.children[3];
  const optionsContainer = dialog.children[4];
  const resultEl = dialog.children[5];
  const actionsContainer = dialog.children[6];

  // Google AI Mode link sits right below the question text and opens via GM_openInTab
  assert.equal(aiLinkEl.tagName, 'A');
  assert.equal(aiLinkEl.target, '_blank');
  assert.equal(aiLinkEl.rel, 'noopener noreferrer');
  assert.equal(new URL(aiLinkEl.href).searchParams.get('udm'), '50');

  let prevented = false;
  aiLinkEl.dispatch('click', { button: 0, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(openedTabs, [{ url: aiLinkEl.href, options: { active: true, insert: true } }]);

  prevented = false;
  aiLinkEl.dispatch('click', { button: 0, metaKey: true, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(openedTabs[1], { url: aiLinkEl.href, options: { active: false, insert: true } });

  prevented = false;
  aiLinkEl.dispatch('auxclick', { button: 1, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(openedTabs[2], { url: aiLinkEl.href, options: { active: false, insert: true } });

  prevented = false;
  aiLinkEl.dispatch('click', { button: 0, shiftKey: true, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(openedTabs.length, 3);

  // Only the close action exists (no retry button)
  assert.deepEqual(actionsContainer.children.map((btn) => btn.textContent), ['關閉']);

  // Click an option twice before the request resolves — only one request is sent
  optionsContainer.children[0].dispatch('click');
  optionsContainer.children[1].dispatch('click');
  assert.equal(fetchCalls, 1);
  assert.equal(optionsContainer.children.every((btn) => btn.disabled), true);

  resolveFetch();
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(resultEl.hidden, false);
  assert.equal(resultEl.textContent, '很遺憾答錯囉！一天僅限答題一次，明天再接再厲！');
  assert.deepEqual(actionsContainer.children.map((btn) => btn.textContent), ['關閉']);
  // Floating quiz button is removed and today's date is persisted
  assert.equal(triggerButton.removed, true);
  assert.match(store.get('dailyQuizAnsweredDate'), /^\d{4}-\d{2}-\d{2}$/);
});

test('createDailyQuizButton stays hidden once answered today or when not logged in', async () => {
  class DOMParser {
    parseFromString(html) {
      return { body: { textContent: html.replace(/<[^>]*>/g, '') } };
    }
  }
  const setup = async ({ storedDate = '', apiResponse = null } = {}) => {
    const store = new Map(storedDate ? [['dailyQuizAnsweredDate', storedDate]] : []);
    const appended = [];
    const document = {
      createElement: () => ({
        addEventListener() {},
        remove() { this.removed = true; }
      }),
      body: { appendChild: (el) => appended.push(el) }
    };
    let fetchCalls = 0;
    const fetch = async () => {
      fetchCalls += 1;
      return { ok: true, json: async () => apiResponse };
    };
    const fns = await loadFunctions('daily_quiz.js', ['createDailyQuizButton', 'getTaipeiDateKey'], {
      DOMParser,
      document,
      fetch,
      window: { location: { protocol: 'https:', origin: 'https://ani.gamer.com.tw' } },
      GM_getValue: (key, fallback) => (store.has(key) ? store.get(key) : fallback),
      GM_setValue: (key, value) => store.set(key, value)
    });
    return { ...fns, store, appended, getFetchCalls: () => fetchCalls };
  };

  // Already recorded today: neither creates the button nor calls the API
  const today = (await setup()).getTaipeiDateKey();
  const cached = await setup({ storedDate: today });
  cached.createDailyQuizButton();
  assert.equal(cached.appended.length, 0);
  assert.equal(cached.getFetchCalls(), 0);

  // Server reports already answered today: removes button and saves today's date
  const answered = await setup({
    apiResponse: { error: 1, msg: '今日已經答過題目了，一天僅限一次機會' }
  });
  answered.createDailyQuizButton();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(answered.appended[0].removed, true);
  assert.equal(answered.store.get('dailyQuizAnsweredDate'), today);

  // Server reports not signed in: removes button without marking today answered
  const guest = await setup({
    apiResponse: { error: 1, nologin: 1, msg: '請先登入' }
  });
  guest.createDailyQuizButton();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(guest.appended[0].removed, true);
  assert.equal(guest.store.has('dailyQuizAnsweredDate'), false);
});

test('saveOption allows clearing text settings while keeping fallback for invalid numbers', async () => {
  const store = new Map([
    ['phoneBarcode', '/OLD1234'],
    ['skipDuration', 89]
  ]);
  const { saveOption } = await loadFunctions('user_settings.js', ['saveOption'], {
    GM_getValue: (key, fallback) => (store.has(key) ? store.get(key) : fallback),
    GM_setValue: (key, value) => store.set(key, value)
  });

  const defaults = { enableAutoInputPaymentInfo: true, phoneBarcode: '', enableSkipVideo: true, skipDuration: 89 };
  const barcodeInput = { value: '   ' };
  saveOption({
    setting: { key: 'enableAutoInputPaymentInfo', input: { key: 'phoneBarcode', type: 'text', uppercase: true } },
    checkBox: { checked: true },
    inputBox: barcodeInput
  }, defaults);
  assert.equal(store.get('phoneBarcode'), '');
  assert.equal(barcodeInput.value, '');

  const skipInput = { value: 'abc' };
  saveOption({
    setting: { key: 'enableSkipVideo', input: { key: 'skipDuration', type: 'number', min: 1 } },
    checkBox: { checked: true },
    inputBox: skipInput
  }, defaults);
  assert.equal(store.get('skipDuration'), 89);
  assert.equal(skipInput.value, 89);
});

test('getCookie returns the first value even when duplicate cookie names exist', async () => {
  const { getCookie } = await loadFunctions('utils.js', ['getCookie'], {
    document: { cookie: 'ANIME_dark_theme=1; other=x; ANIME_dark_theme=0' }
  });

  assert.equal(getCookie('ANIME_dark_theme'), '1');
  assert.equal(getCookie('other'), 'x');
  assert.equal(getCookie('missing'), null);
});

test('skipVideo ignores unloaded videos with NaN duration and invalid skip values', async () => {
  const video = { duration: Number.NaN, currentTime: 10 };
  const document = { querySelector: () => video };
  const { skipVideo } = await loadFunctions('utils.js', ['skipVideo'], { document });
  const event = {
    code: 'Digit1',
    shiftKey: true,
    target: { tagName: 'DIV' },
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() {}
  };

  skipVideo(event, 89);
  assert.equal(video.currentTime, 10);

  video.duration = 1400;
  skipVideo(event, 'invalid');
  assert.equal(video.currentTime, 10);
});

test('danmuku ignores modified Tab and Enter outside its own input box', async () => {
  let prevented = false;
  let sendClicks = 0;
  const document = {
    body: {},
    documentElement: {},
    querySelector: (selector) => {
      if (selector === '#danmutxt') return { value: '' };
      if (selector === '.danmu-send_btn') return { click: () => { sendClicks += 1; } };
      return null;
    }
  };
  const { toggleDanmukuBox, listenDanmuku } = await loadFunctions(
    'danmuku.js',
    ['toggleDanmukuBox', 'listenDanmuku'],
    {
      document,
      hasCommandModifier: (e) => Boolean(e.ctrlKey || e.metaKey || e.altKey),
      isEditableTarget: () => false
    }
  );

  const tabEvent = (extra) => ({
    key: 'Tab',
    target: document.body,
    preventDefault() { prevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() {},
    ...extra
  });

  toggleDanmukuBox(tabEvent({ shiftKey: true }));
  toggleDanmukuBox(tabEvent({ ctrlKey: true }));
  assert.equal(prevented, false);

  listenDanmuku({
    key: 'Enter',
    target: { id: 'other-input', value: 'hello' },
    preventDefault() { prevented = true; },
    stopPropagation() {}
  });
  assert.equal(prevented, false);
  assert.equal(sendClicks, 0);
});

async function loadCombinedFunctions(files, names, context = {}) {
  const sources = await Promise.all(files.map((file) => readFile(path.join(projectRoot, file), 'utf8')));
  const stripped = sources.map((source) => source.replace(/^\s*['"]use strict['"];?\s*/, ''));
  const sandbox = {
    console: { log() {}, error() {} },
    Event: TestEvent,
    URL,
    ...context
  };

  vm.runInNewContext(
    `'use strict';\n${stripped.join('\n\n')}\nglobalThis.__test = { ${names.join(', ')} };`,
    sandbox,
    { filename: files.join('+') }
  );

  return sandbox.__test;
}

test('buildBangumiDataIndex extracts compact gamer ID and title lookup tables', async () => {
  const { buildBangumiDataIndex, normalizeAnimeTitle } = await loadFunctions(
    'bangumi_api.js',
    ['buildBangumiDataIndex', 'normalizeAnimeTitle']
  );

  const rawData = {
    items: [
      {
        title: '葬送のフリーレン',
        titleTranslate: {
          'zh-Hant': ['葬送的芙莉蓮'],
          'zh-Hans': ['葬送的芙莉莲']
        },
        sites: [
          { site: 'bangumi', id: '400602' },
          { site: 'gamer', id: '127579' },
          { site: 'gamer_hk', id: '127580' }
        ]
      },
      {
        title: 'No Bangumi ID',
        sites: [{ site: 'gamer', id: '999999' }]
      }
    ]
  };

  const index = buildBangumiDataIndex(rawData, 1700000000000);
  assert.equal(index.itemCount, 1);
  assert.equal(index.gamerCount, 2);
  assert.equal(index.fetchedAt, 1700000000000);
  assert.equal(index.byGamerId['127579'], 400602);
  assert.equal(index.byGamerId['127580'], 400602);
  assert.equal(index.byGamerId['999999'], undefined);
  assert.equal(index.byTitle[normalizeAnimeTitle('葬送的芙莉蓮')], 400602);
  assert.equal(index.byTitle[normalizeAnimeTitle('葬送的芙莉莲')], 400602);
  assert.equal(index.byTitle[normalizeAnimeTitle('葬送のフリーレン')], 400602);
});

test('bangumiRequest attaches User-Agent & Bearer token and handles 404/401 errors', async () => {
  const requests = [];
  let nextResponse = { status: 200, responseText: JSON.stringify({ id: 1, username: 'tester' }) };

  const { bangumiGetMe, bangumiGetUserCollection, BangumiApiError } = await loadFunctions(
    'bangumi_api.js',
    ['bangumiGetMe', 'bangumiGetUserCollection', 'BangumiApiError'],
    {
      GM_info: { script: { version: '1.5.1' } },
      GM_xmlhttpRequest(opts) {
        requests.push(opts);
        opts.onload(nextResponse);
      }
    }
  );

  const me = await bangumiGetMe('secret-token');
  assert.equal(me.username, 'tester');
  assert.equal(requests[0].headers.Authorization, 'Bearer secret-token');
  assert.match(requests[0].headers['User-Agent'], /akalivaty\/anigamerkit\/1\.5\.1/);

  nextResponse = { status: 404, responseText: JSON.stringify({ title: 'Not Found' }) };
  const collection = await bangumiGetUserCollection('tester', 400602, 'secret-token');
  assert.equal(collection, null);

  nextResponse = { status: 401, responseText: JSON.stringify({ description: 'Invalid token' }) };
  await assert.rejects(
    () => bangumiGetMe('bad-token'),
    (err) => err instanceof BangumiApiError && err.status === 401 && err.code === 'UNAUTHORIZED'
  );
});

test('parseAnimeTitleAndEpisode handles main, decimal, movie and special labels', async () => {
  const { parseAnimeTitleAndEpisode } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_sync.js'],
    ['parseAnimeTitleAndEpisode']
  );

  assert.deepEqual({ ...parseAnimeTitleAndEpisode('葬送的芙莉蓮 [1]') }, {
    title: '葬送的芙莉蓮',
    episodeLabel: '1',
    episodeNumber: 1,
    episodeKind: 'main'
  });

  assert.deepEqual({ ...parseAnimeTitleAndEpisode('作品名稱 [12.5]') }, {
    title: '作品名稱',
    episodeLabel: '12.5',
    episodeNumber: 12.5,
    episodeKind: 'special_number'
  });

  assert.deepEqual({ ...parseAnimeTitleAndEpisode('劇場版作品 [電影]') }, {
    title: '劇場版作品',
    episodeLabel: '電影',
    episodeNumber: null,
    episodeKind: 'movie'
  });

  assert.deepEqual({ ...parseAnimeTitleAndEpisode('作品名稱 [OVA]') }, {
    title: '作品名稱',
    episodeLabel: 'OVA',
    episodeNumber: null,
    episodeKind: 'special'
  });

  assert.deepEqual({ ...parseAnimeTitleAndEpisode('沒有括號的作品') }, {
    title: '沒有括號的作品',
    episodeLabel: '',
    episodeNumber: null,
    episodeKind: 'unknown'
  });
});

test('extractAcgSnFromDocument and parseBangumiSubjectIdInput parse valid IDs only', async () => {
  const { extractAcgSnFromDocument, parseBangumiSubjectIdInput } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_sync.js'],
    ['extractAcgSnFromDocument', 'parseBangumiSubjectIdInput']
  );

  const doc = {
    querySelectorAll: () => [
      { getAttribute: () => 'https://acg.gamer.com.tw/acgDetail.php?s=127579' }
    ]
  };
  assert.equal(extractAcgSnFromDocument(doc), '127579');

  const refDoc = {
    querySelectorAll: () => [
      { getAttribute: () => '/animeRef.php?sn=98765' }
    ]
  };
  assert.equal(extractAcgSnFromDocument(refDoc), '98765');

  assert.equal(parseBangumiSubjectIdInput('400602'), 400602);
  assert.equal(parseBangumiSubjectIdInput('https://bgm.tv/subject/400602'), 400602);
  assert.equal(parseBangumiSubjectIdInput('https://bangumi.tv/subject/400602/ep'), 400602);
  assert.equal(parseBangumiSubjectIdInput('https://chii.in/subject/400602?foo=1'), 400602);
  assert.equal(parseBangumiSubjectIdInput('https://example.com/subject/400602'), null);
  assert.equal(parseBangumiSubjectIdInput('0'), null);
});

test('matchBangumiEpisode supports offset, SP numbers, single-ep movie, and skips OVA', async () => {
  const { matchBangumiEpisode, parseAnimeTitleAndEpisode } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_sync.js'],
    ['matchBangumiEpisode', 'parseAnimeTitleAndEpisode']
  );

  const episodes = [
    { episode: { id: 101, type: 0, sort: 1, ep: 1 }, type: 2 },
    { episode: { id: 102, type: 0, sort: 2, ep: 2 }, type: 0 },
    { episode: { id: 201, type: 1, sort: 12.5, ep: 0 }, type: 0 }
  ];

  assert.equal(
    matchBangumiEpisode(episodes, parseAnimeTitleAndEpisode('測試動畫 [2]'), 0)?.episode?.id,
    102
  );
  assert.equal(
    matchBangumiEpisode(episodes, parseAnimeTitleAndEpisode('測試動畫 [14]'), -12)?.episode?.id,
    102
  );
  assert.equal(
    matchBangumiEpisode(episodes, parseAnimeTitleAndEpisode('測試動畫 [12.5]'), 0)?.episode?.id,
    201
  );
  assert.equal(
    matchBangumiEpisode(episodes, parseAnimeTitleAndEpisode('測試動畫 [OVA]'), 0),
    null
  );

  const movieEpisodes = [{ episode: { id: 301, type: 0, sort: 1, ep: 1 }, type: 0 }];
  assert.equal(
    matchBangumiEpisode(movieEpisodes, parseAnimeTitleAndEpisode('劇場版 [電影]'), 0)?.episode?.id,
    301
  );
});

test('shouldTriggerAutoSync respects ads, threshold, remaining seconds and dedup', async () => {
  const { shouldTriggerAutoSync } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_sync.js'],
    ['shouldTriggerAutoSync']
  );

  assert.equal(shouldTriggerAutoSync({
    currentTime: 1200,
    duration: 1440,
    isAdPlaying: false,
    hasStarted: true,
    thresholdPercent: 80,
    alreadySynced: false
  }), true);

  // Blocked while an ad is playing
  assert.equal(shouldTriggerAutoSync({
    currentTime: 1200,
    duration: 1440,
    isAdPlaying: true,
    hasStarted: true,
    thresholdPercent: 80,
    alreadySynced: false
  }), false);

  // Blocked when already synced
  assert.equal(shouldTriggerAutoSync({
    currentTime: 1400,
    duration: 1440,
    isAdPlaying: false,
    hasStarted: true,
    thresholdPercent: 80,
    alreadySynced: true
  }), false);

  // Triggered when <= 90s remaining even if threshold is 95%
  assert.equal(shouldTriggerAutoSync({
    currentTime: 1360,
    duration: 1440,
    isAdPlaying: false,
    hasStarted: true,
    thresholdPercent: 95,
    alreadySynced: false
  }), true);

  // Not triggered before threshold and with > 90s remaining
  assert.equal(shouldTriggerAutoSync({
    currentTime: 600,
    duration: 1440,
    isAdPlaying: false,
    hasStarted: true,
    thresholdPercent: 80,
    alreadySynced: false
  }), false);
});

test('upsertWatchHistory deduplicates by sn, keeps newest first, and caps length', async () => {
  const { upsertWatchHistory, buildCollectionPayloadPreservingExisting, getBangumiToolbarButtonState } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_sync.js'],
    ['upsertWatchHistory', 'buildCollectionPayloadPreservingExisting', 'getBangumiToolbarButtonState']
  );

  let history = [];
  history = upsertWatchHistory(history, { sn: '100', title: 'A', syncStatus: 'pending' }, 2);
  history = upsertWatchHistory(history, { sn: '200', title: 'B', syncStatus: 'synced' }, 2);
  history = upsertWatchHistory(history, { sn: '100', syncStatus: 'synced' }, 2);

  assert.equal(history.length, 2);
  assert.equal(history[0].sn, '100');
  assert.equal(history[0].title, 'A');
  assert.equal(history[0].syncStatus, 'synced');
  assert.equal(history[1].sn, '200');

  history = upsertWatchHistory(history, { sn: '300', title: 'C', syncStatus: 'synced' }, 2);
  assert.deepEqual(Array.from(history, (item) => item.sn), ['300', '100']);

  assert.deepEqual(
    JSON.parse(JSON.stringify(buildCollectionPayloadPreservingExisting(
      { type: 3, rate: 9, comment: 'great', tags: ['動畫'], private: true },
      2
    ))),
    { type: 2, rate: 9, comment: 'great', tags: ['動畫'], private: true }
  );

  assert.equal(getBangumiToolbarButtonState({ loggedIn: false }).label, 'BGM: 未登入');
  assert.equal(getBangumiToolbarButtonState({ loggedIn: true, tokenInvalid: true }).label, 'BGM: 憑證過期');
  assert.equal(
    getBangumiToolbarButtonState({
      loggedIn: true,
      tokenInvalid: false,
      loading: false,
      subject: { id: 1, name_cn: '測試' },
      matchedEpisode: { episode: { sort: 3 }, type: 2 }
    }).active,
    true
  );
});

test('bundled userscript includes Bangumi modules and @connect directives', async () => {
  const bundled = await readFile(path.join(projectRoot, 'dist', 'anigamer_kits.user.js'), 'utf8');

  assert.match(bundled, /^\/\/\s+@connect\s+api\.bgm\.tv$/m);
  assert.match(bundled, /^\/\/\s+@connect\s+next\.bgm\.tv$/m);
  assert.match(bundled, /^\/\/\s+@connect\s+cdn\.jsdelivr\.net$/m);
  assert.match(bundled, /^\/\/\s+@connect\s+unpkg\.com$/m);
  assert.match(bundled, /function bangumiGetMe\(/);
  assert.match(bundled, /function bangumiGetSubjectRelations\(/);
  assert.match(bundled, /function bangumiGetEpisodeComments\(/);
  assert.match(bundled, /function bangumiLikeEpisodeComment\(/);
  assert.match(bundled, /function resolveBangumiEpisodeWithSeasons\(/);
  assert.match(bundled, /function initializeBangumiSync\(/);
  assert.match(bundled, /function initializeBangumiComments\(/);
  assert.match(bundled, /function openBangumiSettingsDialog\(/);
});

test('getBangumiSubjectThumbUrl picks preferred size, upgrades http, and rejects unsafe schemes', async () => {
  const { getBangumiSubjectThumbUrl } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_sync.js'],
    ['getBangumiSubjectThumbUrl']
  );

  const subject = {
    images: {
      small: 'http://lain.bgm.tv/pic/cover/s/01/88/899.jpg',
      medium: 'https://lain.bgm.tv/pic/cover/m/01/88/899.jpg'
    }
  };
  assert.equal(getBangumiSubjectThumbUrl(subject, 'small'), 'https://lain.bgm.tv/pic/cover/s/01/88/899.jpg');
  assert.equal(getBangumiSubjectThumbUrl(subject, 'medium'), 'https://lain.bgm.tv/pic/cover/m/01/88/899.jpg');
  assert.equal(getBangumiSubjectThumbUrl({ image: 'https://lain.bgm.tv/pic/cover/c/fallback.jpg' }), 'https://lain.bgm.tv/pic/cover/c/fallback.jpg');
  assert.equal(getBangumiSubjectThumbUrl({ images: { small: 'javascript:alert(1)' } }), null);
  assert.equal(getBangumiSubjectThumbUrl(null), null);
});

test('getBangumiSmileUrl and getBangumiReactionSmileUrl resolve official Bangumi smileys', async () => {
  const { getBangumiSmileUrl, getBangumiReactionSmileUrl, BANGUMI_EPISODE_REACTIONS } = await loadFunctions(
    'bangumi_api.js',
    ['getBangumiSmileUrl', 'getBangumiReactionSmileUrl', 'BANGUMI_EPISODE_REACTIONS']
  );

  assert.equal(getBangumiSmileUrl(38), 'https://bgm.tv/img/smiles/tv/15.gif');
  assert.equal(getBangumiSmileUrl(24), 'https://bgm.tv/img/smiles/tv/01.gif');
  assert.equal(getBangumiSmileUrl(124), 'https://bgm.tv/img/smiles/tv/101.gif');
  assert.equal(getBangumiSmileUrl(125), 'https://bgm.tv/img/smiles/tv/102.gif');
  assert.equal(getBangumiSmileUrl(1), 'https://bgm.tv/img/smiles/bgm/01.png');
  assert.equal(getBangumiSmileUrl(0), null);
  assert.equal(getBangumiSmileUrl(999), null);

  assert.equal(getBangumiReactionSmileUrl(0), 'https://bgm.tv/img/smiles/tv/44.gif');
  assert.equal(getBangumiReactionSmileUrl(54), 'https://bgm.tv/img/smiles/tv/15.gif');
  assert.equal(getBangumiReactionSmileUrl(140), 'https://bgm.tv/img/smiles/tv/101.gif');
  assert.equal(BANGUMI_EPISODE_REACTIONS.length, 12);
  for (const item of BANGUMI_EPISODE_REACTIONS) {
    assert.ok(getBangumiReactionSmileUrl(item.value), `expected smile URL for reaction ${item.value}`);
  }
});

test('Bangumi episode comment API helpers hit next.bgm.tv p1 endpoints and handle errors', async () => {
  const calls = [];
  const GM_xmlhttpRequest = (req) => {
    calls.push(req);
    if (req.url.includes('/episodes/999/comments')) {
      req.onload({ status: 404, responseText: '{"message":"not found"}' });
      return;
    }
    if (req.url.includes('/comments/77/like') && req.method === 'PUT') {
      req.onload({ status: 403, responseText: '{"code":"MISSING_SCOPE","message":"missing write:topic"}' });
      return;
    }
    req.onload({
      status: 200,
      responseText: req.method === 'GET' ? JSON.stringify([{ id: 1, content: 'hi' }]) : '{}'
    });
  };

  const {
    bangumiGetEpisodeComments,
    bangumiLikeEpisodeComment,
    bangumiUnlikeEpisodeComment
  } = await loadFunctions(
    'bangumi_api.js',
    ['bangumiGetEpisodeComments', 'bangumiLikeEpisodeComment', 'bangumiUnlikeEpisodeComment'],
    { GM_xmlhttpRequest }
  );

  const list = await bangumiGetEpisodeComments(1227087);
  assert.equal(list.length, 1);
  assert.equal(calls[0].url, 'https://next.bgm.tv/p1/episodes/1227087/comments');
  assert.equal(calls[0].headers.Authorization, undefined);

  const missing = await bangumiGetEpisodeComments(999);
  assert.deepEqual(Array.from(missing), []);

  await bangumiLikeEpisodeComment(42, 54, 'secret-token');
  assert.equal(calls[2].method, 'PUT');
  assert.equal(calls[2].url, 'https://next.bgm.tv/p1/episodes/-/comments/42/like');
  assert.equal(calls[2].headers.Authorization, 'Bearer secret-token');
  assert.equal(calls[2].data, JSON.stringify({ value: 54 }));

  await bangumiUnlikeEpisodeComment(42, 'secret-token');
  assert.equal(calls[3].method, 'DELETE');
  assert.equal(calls[3].url, 'https://next.bgm.tv/p1/episodes/-/comments/42/like');

  await assert.rejects(
    () => bangumiLikeEpisodeComment(77, 54, 'limited-token'),
    (error) => error.status === 403 && error.code === 'MISSING_SCOPE'
  );
});

test('parseBangumiBbcode parses nested tags, smiles, safe URLs, and rejects unsafe schemes', async () => {
  const { parseBangumiBbcode, toSafeBangumiHttpUrl } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_comments.js'],
    ['parseBangumiBbcode', 'toSafeBangumiHttpUrl']
  );

  assert.equal(toSafeBangumiHttpUrl('https://bgm.tv/ep/1'), 'https://bgm.tv/ep/1');
  assert.equal(toSafeBangumiHttpUrl('javascript:alert(1)'), null);
  assert.equal(toSafeBangumiHttpUrl('data:text/html,hi'), null);

  const ast = parseBangumiBbcode('[quote][b]A[/b] 說: 測試[/quote]\r\n[mask]劇透(bgm38)[/mask] https://bgm.tv/ep/123。');
  assert.equal(ast[0].type, 'quote');
  assert.equal(ast[0].children[0].type, 'b');
  const maskNode = ast.find((n) => n.type === 'mask');
  assert.ok(maskNode);
  assert.equal(maskNode.children[1].type, 'smile');
  assert.equal(maskNode.children[1].num, 38);
  const urlNode = ast.find((n) => n.type === 'url');
  assert.equal(urlNode.attr, 'https://bgm.tv/ep/123');

  // Unclosed tag should not drop text
  const unclosed = parseBangumiBbcode('前[b]沒關的粗體');
  assert.equal(unclosed.map((n) => n.value).join(''), '前[b]沒關的粗體');
});

test('filterVisibleBangumiComments, sortBangumiComments, and applyLocalReactionChange work accurately', async () => {
  const {
    filterVisibleBangumiComments,
    sortBangumiComments,
    applyLocalReactionChange
  } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_comments.js'],
    ['filterVisibleBangumiComments', 'sortBangumiComments', 'applyLocalReactionChange']
  );

  const visible = filterVisibleBangumiComments([
    { id: 1, state: 0, createdAt: 100, reactions: [{ value: 54, users: [{ id: 10 }] }], replies: [] },
    { id: 2, state: 5, createdAt: 110, reactions: [], replies: [] },
    { id: 3, state: 5, createdAt: 120, reactions: [], replies: [{ id: 31, state: 0, content: '還在' }] },
    { id: 4, state: 0, createdAt: 200, reactions: [{ value: 80, users: [{ id: 10 }, { id: 11 }] }], replies: [] }
  ]);
  assert.deepEqual(Array.from(visible, (c) => c.id), [1, 3, 4]);
  assert.equal(visible[1].isDeletedPlaceholder, true);
  assert.equal(visible[2].floor, 4);

  assert.deepEqual(Array.from(sortBangumiComments(visible, 'popular'), (c) => c.id), [4, 1, 3]);
  assert.deepEqual(Array.from(sortBangumiComments(visible, 'newest'), (c) => c.id), [4, 3, 1]);
  assert.deepEqual(Array.from(sortBangumiComments(visible, 'oldest'), (c) => c.id), [1, 3, 4]);

  const me = { id: 99, username: 'yuva', nickname: 'Yuva' };
  let reactions = [{ value: 54, users: [{ id: 10, username: 'a', nickname: 'A' }] }];

  // Add reaction
  reactions = applyLocalReactionChange(reactions, { user: me, value: 54, remove: false });
  assert.equal(reactions.length, 1);
  assert.equal(reactions[0].users.length, 2);

  // Switch reaction to another emoji (removes from 54, adds to 80)
  reactions = applyLocalReactionChange(reactions, { user: me, value: 80, remove: false });
  assert.equal(reactions.length, 2);
  assert.equal(reactions.find((r) => r.value === 54).users.length, 1);
  assert.equal(reactions.find((r) => r.value === 80).users.length, 1);

  // Remove active reaction (drops empty bucket 80)
  reactions = applyLocalReactionChange(reactions, { user: me, value: 80, remove: true });
  assert.equal(reactions.length, 1);
  assert.equal(reactions[0].value, 54);
});

test('mountBangumiCommentsLayout wraps commend-title and #w-post-box side-by-side idempotently', async () => {
  const createEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      children: [],
      parentNode: null,
      attributes: {},
      setAttribute(k, v) { this.attributes[k] = v; },
      appendChild(child) {
        if (child.parentNode) {
          const idx = child.parentNode.children.indexOf(child);
          if (idx >= 0) child.parentNode.children.splice(idx, 1);
        }
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      append(...nodes) {
        nodes.forEach((n) => this.appendChild(n));
      },
      insertBefore(newNode, refNode) {
        const idx = this.children.indexOf(refNode);
        newNode.parentNode = this;
        if (idx >= 0) {
          this.children.splice(idx, 0, newNode);
        } else {
          this.children.push(newNode);
        }
        return newNode;
      }
    };
    return el;
  };

  const root = createEl('body');
  const commendTitle = createEl('div');
  const postBox = createEl('div');
  postBox.id = 'w-post-box';
  root.append(commendTitle, postBox);

  const byId = new Map([['w-post-box', postBox]]);
  const fakeDoc = {
    createElement(tag) {
      const el = createEl(tag);
      const proxy = new Proxy(el, {
        set(target, prop, value) {
          target[prop] = value;
          if (prop === 'id' && value) byId.set(value, proxy);
          return true;
        }
      });
      return proxy;
    },
    getElementById: (id) => byId.get(id) || null
  };

  const { mountBangumiCommentsLayout } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_comments.js'],
    ['mountBangumiCommentsLayout']
  );

  const panel = mountBangumiCommentsLayout(commendTitle, postBox, fakeDoc);
  assert.ok(panel);
  assert.equal(panel.id, 'anigamerkit-bgm-comments-panel');
  assert.equal(root.children.length, 1);
  const layout = root.children[0];
  assert.equal(layout.className, 'container-player anigamerkit-comments-layout');
  assert.equal(layout.children.length, 2);
  assert.deepEqual(Array.from(layout.children[0].children), [commendTitle, postBox]);
  assert.equal(layout.children[1], panel);

  // Calling again returns existing panel without duplicating layout
  const panelAgain = mountBangumiCommentsLayout(commendTitle, postBox, fakeDoc);
  assert.equal(panelAgain, panel);
  assert.equal(root.children.length, 1);
});

test('buildBangumiDataIndex tracks multi-subject gamer IDs and bangumiGetSubjectRelations caches results', async () => {
  const requests = [];
  const { buildBangumiDataIndex, bangumiGetSubjectRelations } = await loadFunctions(
    'bangumi_api.js',
    ['buildBangumiDataIndex', 'bangumiGetSubjectRelations'],
    {
      GM_info: { script: { version: '1.7.2' } },
      GM_xmlhttpRequest(opts) {
        requests.push(opts);
        opts.onload({
          status: 200,
          responseText: JSON.stringify([{ id: 599001, type: 2, relation: '续集', name_cn: '第二季' }])
        });
      }
    }
  );

  const index = buildBangumiDataIndex({
    items: [
      {
        title: '野生のラスボスが現れた！',
        sites: [
          { site: 'bangumi', id: '509355' },
          { site: 'gamer', id: '138001' }
        ]
      },
      {
        title: '野生のラスボスが現れた！ 第2期',
        sites: [
          { site: 'bangumi', id: '599001' },
          { site: 'gamer', id: '138001' }
        ]
      }
    ]
  }, 1700000000000);

  assert.equal(index.byGamerId['138001'], 509355);
  assert.deepEqual(Array.from(index.byGamerIds['138001']), [509355, 599001]);

  const rel1 = await bangumiGetSubjectRelations(509355);
  const rel2 = await bangumiGetSubjectRelations(509355);
  assert.equal(rel1.length, 1);
  assert.equal(rel2.length, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.bgm.tv/v0/subjects/509355/subjects');

  await bangumiGetSubjectRelations(509355, { forceReload: true });
  assert.equal(requests.length, 2);
});

test('hasExplicitSeasonInTitle and readAniGamerSeasonEpisodeNumbers parse titles and season lists', async () => {
  const { hasExplicitSeasonInTitle, readAniGamerSeasonEpisodeNumbers } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_sync.js'],
    ['hasExplicitSeasonInTitle', 'readAniGamerSeasonEpisodeNumbers']
  );

  assert.equal(hasExplicitSeasonInTitle('野生的大魔王出現了！'), false);
  assert.equal(hasExplicitSeasonInTitle('葬送的芙莉蓮'), false);
  assert.equal(hasExplicitSeasonInTitle('86－不存在的戰區－'), false);
  assert.equal(hasExplicitSeasonInTitle('鬼滅之刃 柱訓練篇'), false);

  assert.equal(hasExplicitSeasonInTitle('野生的大魔王出現了！ 第二季'), true);
  assert.equal(hasExplicitSeasonInTitle('咒術迴戰 第2季'), true);
  assert.equal(hasExplicitSeasonInTitle('SPY×FAMILY Season 2'), true);
  assert.equal(hasExplicitSeasonInTitle('無職轉生 第二季 Part 2'), true);
  assert.equal(hasExplicitSeasonInTitle('進擊的巨人 The Final Season'), true);
  assert.equal(hasExplicitSeasonInTitle('OVERLORD IV'), true);
  assert.equal(hasExplicitSeasonInTitle('作品名稱 後半'), true);

  const makeLink = (sn, text, parentList, directText = null) => ({
    dataset: { aniVideoSn: String(sn) },
    textContent: text,
    childNodes: directText !== null ? [{ nodeType: 3, textContent: directText }] : [],
    closest: (sel) => (sel === 'ul' ? parentList : null)
  });

  const mainUl = { links: [], querySelectorAll: () => mainUl.links };
  const ovaUl = { links: [], querySelectorAll: () => ovaUl.links };
  mainUl.links.push(
    makeLink(101, '13', mainUl),
    makeLink(102, '14上次觀看', mainUl, '14'),
    makeLink(103, '15', mainUl),
    makeLink(104, '15.5', mainUl)
  );
  ovaUl.links.push(makeLink(201, '1', ovaUl), makeLink(202, 'OVA', ovaUl));

  const fakeDoc = {
    querySelectorAll: () => [...mainUl.links, ...ovaUl.links]
  };

  assert.deepEqual(Array.from(readAniGamerSeasonEpisodeNumbers(fakeDoc, '102')), [13, 14, 15]);
});

test('resolveBangumiEpisodeWithSeasons handles merged multi-season AniGamer entries (reset, continuous, 3 seasons, movie bridge)', async () => {
  const {
    resolveBangumiEpisodeWithSeasons,
    parseAnimeTitleAndEpisode,
    hasExplicitSeasonInTitle,
    getAniGamerDisplayEpisodeNumber
  } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_sync.js'],
    [
      'resolveBangumiEpisodeWithSeasons',
      'parseAnimeTitleAndEpisode',
      'hasExplicitSeasonInTitle',
      'getAniGamerDisplayEpisodeNumber'
    ]
  );

  const makeEpisodes = (subjectId, start, count, { epStart = 1, spSorts = [] } = {}) => {
    const list = [];
    for (let i = 0; i < count; i += 1) {
      list.push({
        episode: {
          id: subjectId * 1000 + i + 1,
          type: 0,
          sort: start + i,
          ep: epStart + i,
          name_cn: `第${start + i}話`
        },
        type: 0
      });
    }
    for (const spSort of spSorts) {
      list.push({
        episode: {
          id: subjectId * 1000 + 900 + Math.round(spSort * 10),
          type: 1,
          sort: spSort,
          ep: 0,
          name_cn: `特別篇 ${spSort}`
        },
        type: 0
      });
    }
    return list;
  };

  // Scenario A1: AniGamer merged 1..24, Bangumi split S1(1..12) + S2(1..12) + un-aired S3(0 eps)
  const bundlesA1 = new Map([
    [509355, { subject: { id: 509355, name_cn: '野生的大魔王出现了！', platform: 'TV', date: '2025-10-01', eps: 12 }, episodes: makeEpisodes(509355, 1, 12) }],
    [600002, { subject: { id: 600002, name_cn: '野生的大魔王出现了！ 第二季', platform: 'TV', date: '2026-10-01', eps: 12 }, episodes: makeEpisodes(600002, 1, 12, { spSorts: [1.5] }) }],
    [600003, { subject: { id: 600003, name_cn: '野生的大魔王出现了！ 第三季', platform: 'TV', date: '2028-01-01', eps: 0 }, episodes: [] }]
  ]);
  const relationsA1 = new Map([
    [509355, [{ id: 600002, type: 2, relation: '续集' }]],
    [600002, [{ id: 509355, type: 2, relation: '前传' }, { id: 600003, type: 2, relation: '续集' }]],
    [600003, [{ id: 600002, type: 2, relation: '前传' }]]
  ]);

  const buildCtx = (rawTitle, aniSeasonEpisodes) => {
    const parsed = parseAnimeTitleAndEpisode(rawTitle);
    return {
      ...parsed,
      hasSeasonInTitle: hasExplicitSeasonInTitle(parsed.title),
      aniSeasonEpisodes
    };
  };

  const range1to24 = Array.from({ length: 24 }, (_, i) => i + 1);
  const resEp24 = await resolveBangumiEpisodeWithSeasons(
    buildCtx('野生的大魔王出現了！ [24]', range1to24),
    { subjectId: 509355, offset: 0, source: 'bangumi-data-id', manual: false, candidateSubjectIds: [509355] },
    {
      loadBundle: async (id) => bundlesA1.get(id),
      getRelations: async (id) => relationsA1.get(id) || []
    }
  );
  assert.equal(resEp24.mode, 'multi-season');
  assert.equal(resEp24.seasons.length, 2); // un-aired S3 skipped
  assert.equal(resEp24.activeSeason.subject.id, 600002);
  assert.equal(resEp24.matchedEpisode.episode.sort, 12);
  assert.equal(resEp24.offset, -12);
  assert.equal(getAniGamerDisplayEpisodeNumber(resEp24.matchedEpisode.episode, resEp24.offset), 24);

  // Also works for decimal special episode [13.5] -> S2 SP 1.5
  const resEp13_5 = await resolveBangumiEpisodeWithSeasons(
    buildCtx('野生的大魔王出現了！ [13.5]', range1to24),
    { subjectId: 509355, offset: 0, source: 'bangumi-data-id', manual: false, candidateSubjectIds: [509355] },
    {
      loadBundle: async (id) => bundlesA1.get(id),
      getRelations: async (id) => relationsA1.get(id) || []
    }
  );
  assert.equal(resEp13_5.activeSeason.subject.id, 600002);
  assert.equal(resEp13_5.matchedEpisode.episode.sort, 1.5);

  // Even while watching ep [5], since title has no season and aniMaxEp(24) > bgmMaxSort(12), both seasons are organized
  const resEp5 = await resolveBangumiEpisodeWithSeasons(
    buildCtx('野生的大魔王出現了！ [5]', range1to24),
    { subjectId: 509355, offset: 0, source: 'bangumi-data-id', manual: false, candidateSubjectIds: [509355] },
    {
      loadBundle: async (id) => bundlesA1.get(id),
      getRelations: async (id) => relationsA1.get(id) || []
    }
  );
  assert.equal(resEp5.seasons.length, 2);
  assert.equal(resEp5.activeSeason.subject.id, 509355);
  assert.equal(resEp5.matchedEpisode.episode.sort, 5);
  assert.equal(getAniGamerDisplayEpisodeNumber(resEp5.seasons[1].episodes[0].episode, resEp5.seasons[1].autoOffset), 13);

  // Scenario A2: Bangumi S2 uses continuous sort 13..24
  const bundlesA2 = new Map([
    [701, { subject: { id: 701, name_cn: '續編測試 S1', platform: 'TV', date: '2024-01-01', eps: 12 }, episodes: makeEpisodes(701, 1, 12) }],
    [702, { subject: { id: 702, name_cn: '續編測試 S2', platform: 'TV', date: '2024-07-01', eps: 12 }, episodes: makeEpisodes(702, 13, 12, { epStart: 13 }) }]
  ]);
  const relationsA2 = new Map([
    [701, [{ id: 702, type: 2, relation: '续集' }]],
    [702, [{ id: 701, type: 2, relation: '前传' }]]
  ]);
  const resA2 = await resolveBangumiEpisodeWithSeasons(
    buildCtx('續編測試 [24]', range1to24),
    { subjectId: 701, offset: 0, source: 'search', manual: false, candidateSubjectIds: [701] },
    {
      loadBundle: async (id) => bundlesA2.get(id),
      getRelations: async (id) => relationsA2.get(id) || []
    }
  );
  assert.equal(resA2.activeSeason.subject.id, 702);
  assert.equal(resA2.matchedEpisode.episode.sort, 24);
  assert.equal(resA2.offset, 0);
  assert.equal(getAniGamerDisplayEpisodeNumber(resA2.matchedEpisode.episode, resA2.offset), 24);

  // Scenario A3: Movie bridge (S1 -> Movie -> S2) skips Movie without shifting S2 numbering
  const bundlesBridge = new Map([
    [801, { subject: { id: 801, name_cn: '橋接測試 S1', platform: 'TV', date: '2023-01-01', eps: 12 }, episodes: makeEpisodes(801, 1, 12) }],
    [802, { subject: { id: 802, name_cn: '橋接測試 劇場版', platform: '剧场版', date: '2023-10-01', eps: 1 }, episodes: makeEpisodes(802, 1, 1) }],
    [803, { subject: { id: 803, name_cn: '橋接測試 S2', platform: 'TV', date: '2024-04-01', eps: 12 }, episodes: makeEpisodes(803, 1, 12) }]
  ]);
  const relationsBridge = new Map([
    [801, [{ id: 802, type: 2, relation: '续集' }]],
    [802, [{ id: 801, type: 2, relation: '前传' }, { id: 803, type: 2, relation: '续集' }]],
    [803, [{ id: 802, type: 2, relation: '前传' }]]
  ]);
  const resBridge = await resolveBangumiEpisodeWithSeasons(
    buildCtx('橋接測試 [13]', range1to24),
    { subjectId: 801, offset: 0, source: 'search', manual: false, candidateSubjectIds: [801] },
    {
      loadBundle: async (id) => bundlesBridge.get(id),
      getRelations: async (id) => relationsBridge.get(id) || []
    }
  );
  assert.deepEqual(Array.from(resBridge.seasons, (s) => s.subject.id), [801, 803]);
  assert.equal(resBridge.activeSeason.subject.id, 803);
  assert.equal(resBridge.matchedEpisode.episode.sort, 1);
  assert.equal(resBridge.offset, -12);
});

test('resolveBangumiEpisodeWithSeasons handles split AniGamer seasons (starting at 1 or S1_last+1) and respects manual bindings', async () => {
  const {
    resolveBangumiEpisodeWithSeasons,
    parseAnimeTitleAndEpisode,
    hasExplicitSeasonInTitle,
    getAniGamerDisplayEpisodeNumber
  } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_sync.js'],
    [
      'resolveBangumiEpisodeWithSeasons',
      'parseAnimeTitleAndEpisode',
      'hasExplicitSeasonInTitle',
      'getAniGamerDisplayEpisodeNumber'
    ]
  );

  const makeEpisodes = (subjectId, start, count, { epStart = 1 } = {}) => (
    Array.from({ length: count }, (_, i) => ({
      episode: {
        id: subjectId * 1000 + i + 1,
        type: 0,
        sort: start + i,
        ep: epStart + i,
        name_cn: `第${start + i}話`
      },
      type: 0
    }))
  );

  const buildCtx = (rawTitle, aniSeasonEpisodes) => {
    const parsed = parseAnimeTitleAndEpisode(rawTitle);
    return {
      ...parsed,
      hasSeasonInTitle: hasExplicitSeasonInTitle(parsed.title),
      aniSeasonEpisodes
    };
  };

  // Scenario B1: AniGamer splits S2 starting at S1_last+1 (25..47), Bangumi S2 starts at 1..23 (with S3 sequel present)
  const bundlesB1 = new Map([
    [901, { subject: { id: 901, name_cn: '咒術 S1', platform: 'TV', date: '2020-10-01', eps: 24 }, episodes: makeEpisodes(901, 1, 24) }],
    [902, { subject: { id: 902, name_cn: '咒術 S2', platform: 'TV', date: '2023-07-01', eps: 23 }, episodes: makeEpisodes(902, 1, 23) }],
    [903, { subject: { id: 903, name_cn: '咒術 S3', platform: 'TV', date: '2026-01-01', eps: 12 }, episodes: makeEpisodes(903, 1, 12) }]
  ]);
  const relationsB1 = new Map([
    [901, [{ id: 902, type: 2, relation: '续集' }]],
    [902, [{ id: 901, type: 2, relation: '前传' }, { id: 903, type: 2, relation: '续集' }]],
    [903, [{ id: 902, type: 2, relation: '前传' }]]
  ]);

  const resB1 = await resolveBangumiEpisodeWithSeasons(
    buildCtx('咒術迴戰 第二季 [25]', Array.from({ length: 23 }, (_, i) => 25 + i)),
    { subjectId: 902, offset: 0, source: 'bangumi-data-id', manual: false, candidateSubjectIds: [902] },
    {
      loadBundle: async (id) => bundlesB1.get(id),
      getRelations: async (id) => relationsB1.get(id) || []
    }
  );
  // Must stay on S2 (NOT jump to S3!) with autoOffset -24
  assert.equal(resB1.mode, 'auto-offset');
  assert.equal(resB1.activeSeason.subject.id, 902);
  assert.equal(resB1.matchedEpisode.episode.sort, 1);
  assert.equal(resB1.offset, -24);
  assert.equal(getAniGamerDisplayEpisodeNumber(resB1.matchedEpisode.episode, resB1.offset), 25);

  // Scenario B1 fallback: even without Bangumi prequel link, DOM aniMinEp=25 computes offset -24
  const resB1NoPrequel = await resolveBangumiEpisodeWithSeasons(
    buildCtx('咒術迴戰 第二季 [26]', Array.from({ length: 23 }, (_, i) => 25 + i)),
    { subjectId: 902, offset: 0, source: 'search', manual: false, candidateSubjectIds: [902] },
    {
      loadBundle: async (id) => bundlesB1.get(id),
      getRelations: async () => []
    }
  );
  assert.equal(resB1NoPrequel.activeSeason.subject.id, 902);
  assert.equal(resB1NoPrequel.matchedEpisode.episode.sort, 2);
  assert.equal(resB1NoPrequel.offset, -24);

  // Scenario B2: AniGamer splits S2 starting at 1..12, Bangumi S2 continues sort 13..24 & ep 13..24
  const bundlesB2 = new Map([
    [911, { subject: { id: 911, name_cn: '分季續編 S1', platform: 'TV', date: '2024-01-01', eps: 12 }, episodes: makeEpisodes(911, 1, 12) }],
    [912, { subject: { id: 912, name_cn: '分季續編 S2', platform: 'TV', date: '2024-07-01', eps: 12 }, episodes: makeEpisodes(912, 13, 12, { epStart: 13 }) }]
  ]);
  const relationsB2 = new Map([
    [911, [{ id: 912, type: 2, relation: '续集' }]],
    [912, [{ id: 911, type: 2, relation: '前传' }]]
  ]);
  const resB2 = await resolveBangumiEpisodeWithSeasons(
    buildCtx('分季續編 第二季 [1]', Array.from({ length: 12 }, (_, i) => i + 1)),
    { subjectId: 912, offset: 0, source: 'bangumi-data-id', manual: false, candidateSubjectIds: [912] },
    {
      loadBundle: async (id) => bundlesB2.get(id),
      getRelations: async (id) => relationsB2.get(id) || []
    }
  );
  assert.equal(resB2.mode, 'auto-offset');
  assert.equal(resB2.activeSeason.subject.id, 912);
  assert.equal(resB2.matchedEpisode.episode.sort, 13);
  assert.equal(resB2.offset, 12);
  assert.equal(getAniGamerDisplayEpisodeNumber(resB2.matchedEpisode.episode, resB2.offset), 1);

  // Scenario B3: AniGamer S2 [25] accidentally matched Bangumi S1 (no prequel) -> walks sequel to S2 #1
  const resB3 = await resolveBangumiEpisodeWithSeasons(
    buildCtx('咒術迴戰 第二季 [25]', Array.from({ length: 23 }, (_, i) => 25 + i)),
    { subjectId: 901, offset: 0, source: 'search', manual: false, candidateSubjectIds: [901] },
    {
      loadBundle: async (id) => bundlesB1.get(id),
      getRelations: async (id) => relationsB1.get(id) || []
    }
  );
  assert.equal(resB3.activeSeason.subject.id, 902);
  assert.equal(resB3.matchedEpisode.episode.sort, 1);
  assert.equal(resB3.offset, -24);
  assert.equal(resB3.seasons.length, 1);

  // Fast path & manual override: 0 relation calls for normal single-season match or manual binding
  let relationCalls = 0;
  const resFast = await resolveBangumiEpisodeWithSeasons(
    buildCtx('單季正常動畫 [3]', Array.from({ length: 12 }, (_, i) => i + 1)),
    { subjectId: 911, offset: 0, source: 'bangumi-data-id', manual: false, candidateSubjectIds: [911] },
    {
      loadBundle: async (id) => bundlesB2.get(id),
      getRelations: async () => {
        relationCalls += 1;
        return [];
      }
    }
  );
  assert.equal(resFast.matchedEpisode.episode.sort, 3);
  assert.equal(relationCalls, 0);

  const resManual = await resolveBangumiEpisodeWithSeasons(
    buildCtx('野生的大魔王出現了！ [24]', Array.from({ length: 24 }, (_, i) => i + 1)),
    { subjectId: 911, offset: 0, source: 'cache', manual: true, candidateSubjectIds: [911] },
    {
      loadBundle: async (id) => bundlesB2.get(id),
      getRelations: async () => {
        relationCalls += 1;
        return [{ id: 912, type: 2, relation: '续集' }];
      }
    }
  );
  assert.equal(resManual.matchedEpisode, null);
  assert.equal(resManual.seasons.length, 1);
  assert.equal(relationCalls, 0);
});

test('bangumiCheckApiStatus classifies healthy, invalid-token, partial, and unreachable states', async () => {
  const runProbe = async (responder, options = {}) => {
    const { bangumiCheckApiStatus, formatBangumiApiStatusResult } = await loadFunctions(
      'bangumi_api.js',
      ['bangumiCheckApiStatus', 'formatBangumiApiStatusResult'],
      {
        GM_xmlhttpRequest(req) {
          responder(req);
        }
      }
    );
    const result = await bangumiCheckApiStatus(options);
    return { result, formatted: formatBangumiApiStatusResult(result) };
  };

  // Anonymous: JSON 401 from both uncached /me endpoints means both servers are healthy
  const anon = await runProbe((req) => {
    req.onload({ status: 401, responseText: JSON.stringify({ title: 'Unauthorized' }) });
  });
  assert.equal(anon.result.ok, true);
  assert.equal(anon.result.partial, false);
  assert.equal(anon.result.tokenInvalid, false);
  assert.equal(anon.result.api.authState, 'anonymous');
  assert.equal(anon.result.commentsApi.authState, 'anonymous');
  assert.equal(anon.formatted.level, 'ok');
  assert.match(anon.formatted.summary, /Bangumi API 正常/);

  // Authenticated with valid token: HTTP 200 on both
  const authed = await runProbe((req) => {
    assert.equal(req.headers.Authorization, 'Bearer secret-token');
    req.onload({ status: 200, responseText: JSON.stringify({ id: 1 }) });
  }, { token: 'secret-token' });
  assert.equal(authed.result.ok, true);
  assert.equal(authed.result.tokenInvalid, false);
  assert.equal(authed.result.api.authState, 'valid');
  assert.equal(authed.formatted.level, 'ok');

  // Authenticated with expired token: HTTP 401 JSON -> API reachable, token invalid
  const expired = await runProbe((req) => {
    req.onload({ status: 401, responseText: JSON.stringify({ title: 'Unauthorized' }) });
  }, { token: 'bad-token' });
  assert.equal(expired.result.ok, true);
  assert.equal(expired.result.tokenInvalid, true);
  assert.equal(expired.formatted.level, 'warn');
  assert.match(expired.formatted.summary, /Token 無效/);

  // Partial outage: api.bgm.tv healthy, next.bgm.tv timed out
  const partial = await runProbe((req) => {
    if (req.url.startsWith('https://api.bgm.tv')) {
      req.onload({ status: 401, responseText: JSON.stringify({ title: 'Unauthorized' }) });
    } else {
      req.ontimeout();
    }
  });
  assert.equal(partial.result.ok, false);
  assert.equal(partial.result.partial, true);
  assert.equal(partial.result.api.ok, true);
  assert.equal(partial.result.commentsApi.ok, false);
  assert.equal(partial.formatted.level, 'warn');
  assert.match(partial.formatted.summary, /部分異常/);
  assert.match(partial.formatted.details, /next\.bgm\.tv 請求逾時/);

  // Full outage: network error + non-JSON HTML 401 (e.g. proxy/captive portal)
  const down = await runProbe((req) => {
    if (req.url.startsWith('https://api.bgm.tv')) {
      req.onerror();
    } else {
      req.onload({ status: 401, responseText: '<html>Proxy Auth Required</html>' });
    }
  });
  assert.equal(down.result.ok, false);
  assert.equal(down.result.partial, false);
  assert.equal(down.formatted.level, 'error');
  assert.match(down.formatted.summary, /無法連線 Bangumi API/);
});

test('getBangumiToolbarButtonState surfaces API connection error instead of unmatched', async () => {
  const { getBangumiToolbarButtonState } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_sync.js'],
    ['getBangumiToolbarButtonState']
  );

  const errState = getBangumiToolbarButtonState({
    loggedIn: true,
    tokenInvalid: false,
    loading: false,
    subject: null,
    lastError: '網路連線失敗'
  });
  assert.equal(errState.label, 'BGM: 連線異常');
  assert.match(errState.title, /網路連線失敗/);
  assert.equal(errState.active, false);
});

test('reconcileWatchHistoryWithEpisodes updates unmatched and pending entries in-place when episodes are DONE', async () => {
  const { reconcileWatchHistoryWithEpisodes } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_sync.js'],
    ['reconcileWatchHistoryWithEpisodes']
  );

  const initialHistory = [
    {
      sn: '101',
      acgSn: '5001',
      animeKey: 'acg:5001',
      title: 'FX 戰士久留美',
      episodeLabel: '12',
      watchedAt: 1700000001000,
      bgmSubjectId: null,
      bgmSubjectName: 'FX 戰士久留美',
      bgmEpisodeId: null,
      syncStatus: 'unmatched',
      lastError: '未配對條目'
    },
    {
      sn: '102',
      acgSn: '5001',
      animeKey: 'acg:5001',
      title: 'FX 戰士久留美',
      episodeLabel: '11',
      watchedAt: 1700000000000,
      bgmSubjectId: 622288,
      bgmSubjectName: 'FX战士久留美',
      bgmEpisodeId: 9011,
      syncStatus: 'pending',
      lastError: '網路連線失敗'
    },
    {
      sn: '103',
      acgSn: '9999',
      animeKey: 'acg:9999',
      title: '其他作品',
      episodeLabel: '1',
      watchedAt: 1699999999000,
      bgmSubjectId: null,
      bgmSubjectName: '其他作品',
      bgmEpisodeId: null,
      syncStatus: 'unmatched',
      lastError: '未配對條目'
    }
  ];

  const { history, updatedCount } = reconcileWatchHistoryWithEpisodes(initialHistory, {
    subject: { id: 622288, name: 'FX戦士くるみちゃん', name_cn: 'FX战士久留美' },
    episodes: [
      { episode: { id: 9011, type: 0, sort: 11, ep: 11 }, type: 0 }, // NOT_COLLECTED
      { episode: { id: 9012, type: 0, sort: 12, ep: 12 }, type: 2 }  // DONE
    ],
    animeKey: 'acg:5001',
    acgSn: '5001',
    title: 'FX 戰士久留美'
  });

  assert.equal(updatedCount, 1);
  assert.equal(history[0].sn, '101');
  assert.equal(history[0].watchedAt, 1700000001000);
  assert.equal(history[0].syncStatus, 'synced');
  assert.equal(history[0].bgmSubjectId, 622288);
  assert.equal(history[0].bgmSubjectName, 'FX战士久留美');
  assert.equal(history[0].bgmEpisodeId, 9012);
  assert.equal(history[0].lastError, '');

  // Still not DONE on Bangumi -> stays pending
  assert.equal(history[1].syncStatus, 'pending');
  // Unrelated anime -> untouched
  assert.equal(history[2].syncStatus, 'unmatched');
});

test('retryPendingWatchHistory resolves unmatched entries and reconciles manually-synced episodes without redundant writes', async () => {
  const store = new Map([
    ['bangumiToken', 'valid-token'],
    ['bangumiUser', { id: 1, username: 'tester', nickname: 'Tester' }],
    ['bangumiTokenInvalid', false],
    ['bangumiAutoAddCollection', true],
    ['bangumiSubjectMappings', {}],
    ['bangumiDataIndex', { version: 2, byGamerId: {}, byGamerIds: {}, byTitle: {}, itemCount: 1, gamerCount: 0, fetchedAt: Date.now() }],
    ['bangumiWatchHistory', [
      {
        sn: '201',
        acgSn: null,
        animeKey: 'title:fx戰士久留美',
        title: 'FX 戰士久留美',
        episodeLabel: '12',
        watchedAt: 1700000002000,
        bgmSubjectId: null,
        bgmSubjectName: 'FX 戰士久留美',
        bgmEpisodeId: null,
        syncStatus: 'unmatched',
        lastError: '未配對條目'
      },
      {
        sn: '202',
        acgSn: null,
        animeKey: 'title:世界最強的魔女就此開始',
        title: '世界最強的魔女，就此開始',
        episodeLabel: '11',
        watchedAt: 1700000001000,
        bgmSubjectId: null,
        bgmSubjectName: '世界最強的魔女，就此開始',
        bgmEpisodeId: null,
        syncStatus: 'unmatched',
        lastError: '未配對條目'
      }
    ]]
  ]);

  const putRequests = [];
  const toasts = [];

  const { retryPendingWatchHistory, getBangumiWatchHistory } = await loadCombinedFunctions(
    ['bangumi_api.js', 'bangumi_sync.js'],
    ['retryPendingWatchHistory', 'getBangumiWatchHistory'],
    {
      GM_getValue: (k, d) => (store.has(k) ? store.get(k) : d),
      GM_setValue: (k, v) => { store.set(k, v); },
      showFloatingMessage: (msg) => { toasts.push(msg); },
      window: { dispatchEvent() {} },
      GM_xmlhttpRequest(req) {
        if (req.url.includes('/v0/search/subjects')) {
          const body = JSON.parse(req.data);
          if (body.keyword.includes('久留美')) {
            req.onload({ status: 200, responseText: JSON.stringify({ data: [{ id: 622288, name: 'FX戦士くるみちゃん', name_cn: 'FX战士久留美' }] }) });
          } else {
            req.onload({ status: 200, responseText: JSON.stringify({ data: [{ id: 646154, name: '世界最強の魔女、始めました', name_cn: '世界最强的魔女，就此开始' }] }) });
          }
          return;
        }
        if (req.url.endsWith('/v0/subjects/622288')) {
          req.onload({ status: 200, responseText: JSON.stringify({ id: 622288, name: 'FX戦士くるみちゃん', name_cn: 'FX战士久留美', eps: 12 }) });
          return;
        }
        if (req.url.endsWith('/v0/subjects/646154')) {
          req.onload({ status: 200, responseText: JSON.stringify({ id: 646154, name: '世界最強の魔女、始めました', name_cn: '世界最强的魔女，就此开始', eps: 12 }) });
          return;
        }
        if (req.url.includes('/collections/622288/episodes')) {
          // Already marked DONE manually on Bangumi
          req.onload({ status: 200, responseText: JSON.stringify({ total: 1, data: [{ episode: { id: 812, type: 0, sort: 12, ep: 12 }, type: 2 }] }) });
          return;
        }
        if (req.url.includes('/collections/646154/episodes')) {
          // Not yet marked DONE on Bangumi -> should be synced via PUT
          req.onload({ status: 200, responseText: JSON.stringify({ total: 1, data: [{ episode: { id: 911, type: 0, sort: 11, ep: 11 }, type: 0 }] }) });
          return;
        }
        if (req.url.includes('/v0/users/tester/collections/')) {
          req.onload({ status: 200, responseText: JSON.stringify({ type: 3 }) });
          return;
        }
        if (req.method === 'PUT' && req.url.includes('/collections/-/episodes/')) {
          putRequests.push(req.url);
          req.onload({ status: 204, responseText: '' });
          return;
        }
        req.onload({ status: 404, responseText: '{}' });
      }
    }
  );

  const res = await retryPendingWatchHistory();
  assert.deepEqual({ ...res }, { retried: 2, succeeded: 2 });
  // Only ep 911 needed a PUT; ep 812 was already DONE so no redundant write
  assert.equal(putRequests.length, 1);
  assert.match(putRequests[0], /\/episodes\/911$/);

  const updated = getBangumiWatchHistory();
  assert.equal(updated[0].sn, '201');
  assert.equal(updated[0].watchedAt, 1700000002000);
  assert.equal(updated[0].syncStatus, 'synced');
  assert.equal(updated[0].bgmSubjectId, 622288);
  assert.equal(updated[0].bgmSubjectName, 'FX战士久留美');
  assert.equal(updated[0].bgmEpisodeId, 812);
  assert.equal(updated[0].lastError, '');

  assert.equal(updated[1].sn, '202');
  assert.equal(updated[1].watchedAt, 1700000001000);
  assert.equal(updated[1].syncStatus, 'synced');
  assert.equal(updated[1].bgmSubjectId, 646154);
  assert.equal(updated[1].bgmEpisodeId, 911);
  assert.equal(updated[1].lastError, '');
  assert.ok(toasts.some((m) => m.includes('2 / 2')));
});
