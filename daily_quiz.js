'use strict';

const DAILY_QUIZ_QUESTION_URL = '/ajax/animeGetQuestion.php';
const DAILY_QUIZ_ANSWER_URL = '/ajax/animeAnsQuestion.php';
const DAILY_QUIZ_AI_SEARCH_URL = 'https://www.google.com/search';
const DAILY_QUIZ_OPTION_KEYS = ['a1', 'a2', 'a3', 'a4'];
const DAILY_QUIZ_ANSWERED_DATE_KEY = 'dailyQuizAnsweredDate';

/**
 * The quiz API returns HTML fragments; read them as plain text without running anything in them.
 * @param {string} html
 * @returns {string}
 **/
function htmlToText(html) {
    return new DOMParser().parseFromString(String(html ?? ''), 'text/html').body?.textContent?.trim() ?? '';
}

/**
 * Bahamut daily quizzes reset at midnight Taiwan time (UTC+8, no DST).
 * @param {Date} [now]
 * @returns {string} YYYY-MM-DD in Asia/Taipei
 **/
function getTaipeiDateKey(now = new Date()) {
    return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function isAlreadyAnsweredMessage(message) {
    return /已經答過|已答過|僅限一次/.test(String(message ?? ''));
}

function isQuizAnsweredToday(now = new Date()) {
    return GM_getValue(DAILY_QUIZ_ANSWERED_DATE_KEY, '') === getTaipeiDateKey(now);
}

function markQuizAnsweredToday(button = null, now = new Date()) {
    GM_setValue(DAILY_QUIZ_ANSWERED_DATE_KEY, getTaipeiDateKey(now));
    (button ?? document.getElementById('anigamerkitQuizBtn'))?.remove();
}

/**
 * Build a Google AI Mode (udm=50) URL prefilled with the anime title, question and options.
 * @param {Object} question
 * @returns {string}
 **/
function buildQuizAiSearchUrl(question) {
    const game = htmlToText(question?.game);
    const text = htmlToText(question?.question);
    const options = DAILY_QUIZ_OPTION_KEYS
        .map((key, index) => {
            const optionText = htmlToText(question?.[key]);
            return optionText ? `${index + 1}. ${optionText}` : '';
        })
        .filter(Boolean)
        .join(' ');
    const query = [
        game ? `作品：${game}` : '',
        text,
        options ? `選項：${options}` : ''
    ].filter(Boolean).join(' ');

    const url = new URL(DAILY_QUIZ_AI_SEARCH_URL);
    url.searchParams.set('udm', '50');
    url.searchParams.set('q', query);
    return url.toString();
}

/**
 * Open Google AI Mode via GM_openInTab so the browser creates a fresh tab
 * (Sec-Fetch-Site: none) instead of a cross-site navigation from ani.gamer.com.tw,
 * avoiding Google AI Mode's cross-site "malicious query" confirmation prompt.
 * @param {string} url
 * @param {boolean} [active=true]
 * @returns {boolean}
 **/
function openQuizAiSearchTab(url, active = true) {
    if (typeof GM_openInTab !== 'function') {
        return false;
    }
    try {
        GM_openInTab(url, { active, insert: true });
        return true;
    } catch (error) {
        console.error('Failed to open quiz AI search tab:', error);
        return false;
    }
}

/**
 * @param {Object} response - animeAnsQuestion.php result
 * @returns {{ correct: boolean, message: string, attemptUsed: boolean }}
 **/
function getQuizAnswerResult(response) {
    if (!response || response.error || (!response.ok && !response.gift)) {
        const msg = htmlToText(response?.msg);
        const isWrong = msg === '答題錯誤';
        const message = isWrong
            ? '很遺憾答錯囉！一天僅限答題一次，明天再接再厲！'
            : (msg || '答題失敗');
        return {
            correct: false,
            message,
            attemptUsed: isWrong || isAlreadyAnsweredMessage(msg)
        };
    }
    const gift = htmlToText(response.gift);
    return {
        correct: true,
        message: gift ? `恭喜答對！${gift}` : '恭喜答對！',
        attemptUsed: true
    };
}

/**
 * Round button left of the settings button that opens today's 動漫通 quiz,
 * e.g. after autoplay or marathon mode skipped it. Hidden once today's quiz is answered.
 **/
function createDailyQuizButton() {
    if (isQuizAnsweredToday()) {
        return;
    }

    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'anigamerkitQuizBtn';
    button.className = 'anigamerkit-quiz-button';
    button.textContent = '答';
    button.title = '動漫通每日答題';

    let pendingInitialCheck = null;
    if (/^https?:$/.test(window.location?.protocol || '')) {
        pendingInitialCheck = fetchQuizQuestion();
        pendingInitialCheck.then((quizResult) => {
            pendingInitialCheck = null;
            if (quizResult.alreadyAnswered) {
                markQuizAnsweredToday(button);
            } else if (quizResult.nologin) {
                button.remove();
            }
        });
    }

    button.addEventListener('click', () => openDailyQuiz(button, pendingInitialCheck));
    document.body.appendChild(button);
}

/**
 * Each user gets one attempt per day; the API refuses once today's quiz has been answered
 * ("今日已經答過題目了，一天僅限一次機會"), or when not signed in.
 * @returns {Promise<{ question: Object|null, message: string, alreadyAnswered: boolean, nologin: boolean }>}
 **/
async function fetchQuizQuestion() {
    try {
        const url = new URL(DAILY_QUIZ_QUESTION_URL, window.location.origin);
        url.searchParams.set('t', Date.now());
        const response = await fetch(url, { credentials: 'include' });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        const question = await response.json();
        if (question?.error || !question?.token) {
            const msg = htmlToText(question?.msg);
            return {
                question: null,
                message: msg || '目前無法答題',
                alreadyAnswered: isAlreadyAnsweredMessage(msg),
                nologin: Boolean(question?.nologin) || msg.includes('請先登入')
            };
        }
        return { question, message: '', alreadyAnswered: false, nologin: false };
    } catch (error) {
        console.error('Failed to load quiz:', error);
        return { question: null, message: '無法取得動漫通題目', alreadyAnswered: false, nologin: false };
    }
}

async function openDailyQuiz(button, initialCheckPromise = null) {
    if (document.querySelector('.anigamerkit-quiz-dialog')) {
        return;
    }

    button.disabled = true;
    let quizResult;
    try {
        quizResult = await (initialCheckPromise || fetchQuizQuestion());
    } finally {
        button.disabled = false;
    }

    if (!quizResult.question) {
        if (quizResult.alreadyAnswered) {
            markQuizAnsweredToday(button);
        } else if (quizResult.nologin) {
            button.remove();
        }
        // e.g. "今日已經答過題目了，一天僅限一次機會"
        showFloatingMessage(quizResult.message, 3000);
        return;
    }
    if (document.querySelector('.anigamerkit-quiz-dialog')) {
        return;
    }
    showDailyQuizDialog(quizResult.question, button);
}

function showDailyQuizDialog(question, triggerButton = null) {
    const dialog = document.createElement('dialog');
    dialog.className = 'anigamerkit-quiz-dialog';
    dialog.classList.toggle('is-dark', isCookieFlagEnabled(getCookie('ANIME_dark_theme')));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.appendChild(dialog);

    const title = document.createElement('h3');
    title.className = 'anigamerkit-quiz-title';
    title.textContent = '動漫通';

    const game = document.createElement('div');
    game.className = 'anigamerkit-quiz-game';
    game.textContent = `關連作品：${htmlToText(question.game)}`;

    const author = htmlToText(question.userid);
    const questionText = htmlToText(question.question);
    const text = document.createElement('p');
    text.className = 'anigamerkit-quiz-question';
    text.textContent = author ? `${questionText}（作者：${author}）` : questionText;

    const aiSearch = document.createElement('a');
    aiSearch.className = 'anigamerkit-quiz-ai-link';
    aiSearch.href = buildQuizAiSearchUrl(question);
    aiSearch.target = '_blank';
    aiSearch.rel = 'noopener noreferrer';
    aiSearch.textContent = 'Google AI 模式查詢 ↗';
    aiSearch.addEventListener('click', (event) => {
        const button = event?.button ?? 0;
        if (button !== 0 || event?.shiftKey || event?.altKey) {
            return;
        }
        if (openQuizAiSearchTab(aiSearch.href, !(event?.metaKey || event?.ctrlKey))) {
            event?.preventDefault?.();
        }
    });
    aiSearch.addEventListener('auxclick', (event) => {
        if (event?.button !== 1) {
            return;
        }
        if (openQuizAiSearchTab(aiSearch.href, false)) {
            event?.preventDefault?.();
        }
    });

    const options = document.createElement('div');
    options.className = 'anigamerkit-quiz-options';

    const result = document.createElement('p');
    result.className = 'anigamerkit-quiz-result';
    result.hidden = true;

    const actions = document.createElement('div');
    actions.className = 'anigamerkit-quiz-actions';

    // Closing without an answer submits nothing (the player's own close button answers 0)
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'anigamerkit-quiz-action';
    close.textContent = '關閉';
    close.addEventListener('click', () => dialog.close());
    actions.append(close);

    let submitted = false;
    const optionButtons = DAILY_QUIZ_OPTION_KEYS.map((key, index) => {
        const option = document.createElement('button');
        option.type = 'button';
        option.className = 'anigamerkit-quiz-option';
        option.textContent = htmlToText(question[key]);
        option.addEventListener('click', () => submitAnswer(index + 1, option));
        options.appendChild(option);
        return option;
    });

    dialog.replaceChildren(title, game, text, aiSearch, options, result, actions);
    dialog.showModal();

    async function submitAnswer(answer, option) {
        if (submitted) {
            return;
        }
        submitted = true;
        optionButtons.forEach((button) => {
            button.disabled = true;
        });
        option.classList.add('is-selected');

        const body = new FormData();
        body.append('token', question.token);
        body.append('ans', answer);
        let correct = false;
        try {
            const response = await fetch(DAILY_QUIZ_ANSWER_URL, { method: 'POST', credentials: 'include', body });
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            const data = await response.json();
            const answerResult = getQuizAnswerResult(data);
            correct = answerResult.correct;
            result.textContent = answerResult.message;
            if (answerResult.attemptUsed) {
                markQuizAnsweredToday(triggerButton);
            }
        } catch (error) {
            console.error('Failed to submit quiz answer:', error);
            result.textContent = '送出答案失敗';
        }
        result.classList.toggle('is-correct', correct);
        result.classList.toggle('is-wrong', !correct);
        result.hidden = false;
    }
}
