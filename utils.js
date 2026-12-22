'use strict';

/**
 * Run the callback once the DOM is parsed (or immediately if it already is).
 * @param {Function} callback
 * @returns {void}
 **/
function onDomReady(callback) {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', callback, { once: true });
    } else {
        callback();
    }
}

/**
 * Run the callback after window load (or immediately if the page has already loaded).
 * @param {Function} callback
 * @returns {void}
 **/
function onWindowLoad(callback) {
    if (document.readyState === 'complete') {
        callback();
    } else {
        window.addEventListener('load', callback, { once: true });
    }
}

/**
 * Resolve with the first element matching the selector, or null after the timeout.
 * @param {string} selector
 * @param {number} timeout - Milliseconds to wait before giving up
 * @returns {Promise<Element|null>}
 **/
function waitForElement(selector, timeout = 10000) {
    return new Promise((resolve) => {
        const existing = document.querySelector(selector);
        if (existing) {
            resolve(existing);
            return;
        }

        const observer = new MutationObserver(() => {
            const element = document.querySelector(selector);
            if (element) {
                observer.disconnect();
                clearTimeout(timer);
                resolve(element);
            }
        });
        const timer = setTimeout(() => {
            observer.disconnect();
            resolve(null);
        }, timeout);
        observer.observe(document.documentElement, { childList: true, subtree: true });
    });
}

function isEditableTarget(target) {
    return Boolean(target && (
        target.tagName === 'INPUT'
        || target.tagName === 'TEXTAREA'
        || target.tagName === 'SELECT'
        || target.isContentEditable
    ));
}

function hasCommandModifier(event) {
    return Boolean(event.ctrlKey || event.metaKey || event.altKey);
}

function setInputValue(input, value) {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
}

function isCookieFlagEnabled(value) {
    return value !== null && !['', '0', 'false', 'off'].includes(String(value).toLowerCase());
}

function injectStyles() {
    const css = `
        .anigamerkit-settings-panel {
            display: flex;
            flex-direction: column;
            position: fixed;
            right: 20px;
            bottom: 60px;
            width: 520px;
            max-width: calc(100vw - 40px);
            max-height: 50vh;
            min-height: 280px;
            box-sizing: border-box;
            padding: 10px 15px;
            margin-bottom: 20px;
            background-color: rgba(255, 255, 255, 0.7);
            border: 1px solid #ccc;
            border-radius: 8px;
            box-shadow: 0 4px 8px rgba(0, 0, 0, 0.1);
            z-index: 2147483647;
            font-size: 14px;
            opacity: 0;
            transition: opacity 0.2s;
        }

        .anigamerkit-settings-panel.is-visible {
            opacity: 1;
        }

        .anigamerkit-settings-title {
            font-weight: bold;
            text-align: center;
            font-size: 20px;
            user-select: none;
        }

        .anigamerkit-settings-options {
            display: flex;
            flex: 1 1 auto;
            flex-direction: column;
            min-height: 0;
            margin-top: 10px;
            overflow-y: auto;
        }

        .anigamerkit-settings-option {
            display: flex;
            align-items: center;
            margin-bottom: 10px;
        }

        .anigamerkit-settings-checkbox {
            width: 20px;
            height: 20px;
            /* Native checkbox tinted to match the Apply button */
            accent-color: rgb(64, 195, 221);
        }

        .anigamerkit-settings-label {
            margin-left: 5px;
            font-size: 16px;
            user-select: none;
        }

        .anigamerkit-settings-input {
            position: relative;
            bottom: 1px;
            width: 100px;
            height: 25px;
            box-sizing: border-box;
            margin-left: 8px;
            padding: 5px;
            border: 1px solid #ccc;
            border-radius: 5px;
            font-size: 14px;
            outline: none;
        }

        .anigamerkit-settings-range {
            width: 100px;
            margin-left: 8px;
            accent-color: rgb(64, 195, 221);
        }

        .anigamerkit-settings-range-value {
            min-width: 3.5em;
            margin-left: 6px;
            font-size: 14px;
            text-align: left;
        }

        .anigamerkit-settings-apply {
            flex-shrink: 0;
            align-self: center;
            margin: 5px;
            padding: 10px 20px;
            background-color: rgba(64, 195, 221, 0.9);
            color: white;
            border: none;
            border-radius: 5px;
            cursor: pointer;
        }

        .anigamerkit-settings-action-btn {
            margin-left: 8px;
            padding: 4px 10px;
            border: 1px solid rgba(64, 195, 221, 0.9);
            border-radius: 5px;
            background-color: rgba(64, 195, 221, 0.16);
            color: rgb(16, 118, 138);
            font-size: 13px;
            font-weight: bold;
            cursor: pointer;
            white-space: nowrap;
        }

        .anigamerkit-settings-action-btn:hover {
            background-color: rgba(64, 195, 221, 0.3);
        }

        .anigamerkit-settings-dark-text {
            color: black;
        }

        .anigamerkit-floating-video {
            position: fixed !important;
            right: auto !important;
            bottom: auto !important;
            width: 30vw;
            aspect-ratio: 16 / 9;
            min-width: min(240px, calc(100vw - 32px)) !important;
            min-height: min(135px, calc(100vh - 88px)) !important;
            max-width: calc(100vw - 32px) !important;
            max-height: calc(100vh - 88px) !important;
            box-sizing: border-box !important;
            margin: 0 !important;
            overflow: hidden;
            background: #000;
            border-radius: 8px;
            box-shadow: 0 6px 24px rgba(0, 0, 0, 0.45);
            cursor: grab;
            /* Stays below the settings button and panel (2147483647) so they are never covered */
            z-index: 2147483640 !important;
        }

        .anigamerkit-floating-video.is-dragging {
            cursor: grabbing;
        }

        .anigamerkit-floating-video .vjs-control-bar {
            cursor: default;
        }

        .anigamerkit-floating-video .vjs-control {
            cursor: pointer;
        }

        .anigamerkit-floating-resize-handle {
            position: absolute;
            box-sizing: border-box;
            z-index: 2147483647;
            touch-action: none;
            user-select: none;
            width: 20px;
            height: 20px;
            border: 0;
            background: transparent;
            filter: drop-shadow(0 0 2px rgba(0, 0, 0, 0.85));
            opacity: 0;
            transition: opacity 0.15s ease;
        }

        .anigamerkit-floating-video:hover .anigamerkit-floating-resize-handle {
            opacity: 0.72;
        }

        .anigamerkit-floating-resize-handle:hover,
        .anigamerkit-floating-resize-handle:active {
            opacity: 1;
        }

        .anigamerkit-floating-resize-handle.is-nw {
            top: 0;
            left: 0;
            border-top: 3px solid white;
            border-left: 3px solid white;
            cursor: nwse-resize;
        }

        .anigamerkit-floating-resize-handle.is-ne {
            top: 0;
            right: 0;
            border-top: 3px solid white;
            border-right: 3px solid white;
            cursor: nesw-resize;
        }

        .anigamerkit-floating-resize-handle.is-sw {
            bottom: 0;
            left: 0;
            border-bottom: 3px solid white;
            border-left: 3px solid white;
            cursor: nesw-resize;
        }

        .anigamerkit-floating-resize-handle.is-se {
            right: 0;
            bottom: 0;
            border-right: 3px solid white;
            border-bottom: 3px solid white;
            cursor: nwse-resize;
        }

        .anigamerkit-episode-poster {
            position: absolute;
            inset: 0;
            width: 100%;
            height: 100%;
            object-fit: contain;
            background-color: #000;
            pointer-events: none;
        }

        .anigamerkit-context-menu {
            position: fixed;
            z-index: 2147483647;
            min-width: 150px;
            padding: 4px 0;
            box-sizing: border-box;
            background-color: rgba(255, 255, 255, 0.95);
            border: 1px solid #ccc;
            border-radius: 8px;
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
            font-size: 14px;
        }

        .anigamerkit-context-menu-item {
            display: block;
            width: 100%;
            padding: 8px 14px;
            border: 0;
            background: transparent;
            color: #222;
            font-size: 14px;
            text-align: left;
            cursor: pointer;
        }

        .anigamerkit-context-menu-item:hover:not(:disabled),
        .anigamerkit-context-menu-item:focus-visible {
            background-color: rgba(64, 195, 221, 0.18);
            outline: none;
        }

        .anigamerkit-context-menu-item:disabled {
            color: #999;
            cursor: default;
        }

        .anigamerkit-context-menu.is-dark {
            background-color: rgba(40, 40, 40, 0.95);
            border-color: #4a4a4a;
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.5);
        }

        .anigamerkit-context-menu.is-dark .anigamerkit-context-menu-item {
            color: #eee;
        }

        .anigamerkit-context-menu.is-dark .anigamerkit-context-menu-item:hover:not(:disabled),
        .anigamerkit-context-menu.is-dark .anigamerkit-context-menu-item:focus-visible {
            background-color: rgba(64, 195, 221, 0.3);
        }

        .anigamerkit-context-menu.is-dark .anigamerkit-context-menu-item:disabled {
            color: #777;
        }

        .anigamerkit-quiz-button {
            position: fixed;
            right: 70px;
            bottom: 20px;
            width: 40px;
            height: 40px;
            padding: 0;
            border: none;
            border-radius: 50%;
            background-color: rgba(255, 255, 255, 0.9);
            color: rgba(64, 195, 221, 0.9);
            font-size: 18px;
            font-weight: bold;
            cursor: pointer;
            z-index: 2147483647;
        }

        .anigamerkit-quiz-button:disabled {
            cursor: progress;
            opacity: 0.6;
        }

        .anigamerkit-quiz-dialog {
            width: min(480px, calc(100vw - 32px));
            box-sizing: border-box;
            padding: 16px 20px;
            border: 1px solid #ccc;
            border-radius: 8px;
            background-color: #fff;
            color: #222;
            font-size: 15px;
            box-shadow: 0 6px 24px rgba(0, 0, 0, 0.3);
        }

        .anigamerkit-quiz-dialog::backdrop {
            background: rgba(0, 0, 0, 0.45);
        }

        .anigamerkit-quiz-dialog.is-dark {
            border-color: #4a4a4a;
            background-color: #282828;
            color: #eee;
        }

        .anigamerkit-quiz-title {
            margin: 0 0 4px;
            font-size: 20px;
            font-weight: bold;
        }

        .anigamerkit-quiz-game {
            color: #888;
            font-size: 13px;
        }

        .anigamerkit-quiz-question {
            margin: 12px 0 8px;
            line-height: 1.6;
        }

        .anigamerkit-quiz-ai-link {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            margin: 0 0 12px;
            padding: 4px 10px;
            border: 1px solid rgba(64, 195, 221, 0.55);
            border-radius: 999px;
            color: rgb(32, 148, 173);
            font-size: 13px;
            text-decoration: none;
        }

        .anigamerkit-quiz-ai-link:hover,
        .anigamerkit-quiz-ai-link:focus-visible {
            border-color: rgb(64, 195, 221);
            background-color: rgba(64, 195, 221, 0.14);
            outline: none;
        }

        .anigamerkit-quiz-dialog.is-dark .anigamerkit-quiz-ai-link {
            color: rgb(110, 214, 235);
        }

        .anigamerkit-quiz-options {
            display: grid;
            gap: 8px;
        }

        .anigamerkit-quiz-option {
            padding: 8px 12px;
            border: 1px solid rgba(128, 128, 128, 0.45);
            border-radius: 6px;
            background: transparent;
            color: inherit;
            font-size: 15px;
            text-align: left;
            cursor: pointer;
        }

        .anigamerkit-quiz-option:hover:not(:disabled),
        .anigamerkit-quiz-option.is-selected {
            border-color: rgb(64, 195, 221);
            background-color: rgba(64, 195, 221, 0.18);
        }

        .anigamerkit-quiz-option:disabled {
            cursor: default;
        }

        .anigamerkit-quiz-result {
            margin: 12px 0 0;
            font-weight: bold;
        }

        .anigamerkit-quiz-result.is-correct {
            color: rgb(40, 167, 69);
        }

        .anigamerkit-quiz-result.is-wrong {
            color: rgb(220, 53, 69);
        }

        .anigamerkit-quiz-actions {
            display: flex;
            justify-content: flex-end;
            gap: 8px;
            margin-top: 14px;
        }

        .anigamerkit-quiz-action {
            padding: 6px 16px;
            border: none;
            border-radius: 5px;
            background-color: rgba(64, 195, 221, 0.9);
            color: white;
            cursor: pointer;
        }

        .anigamerkit-player-toolbar {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
            padding: 14px 0;
        }

        .anigamerkit-toolbar-toggle {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 5px 12px;
            border: 1px solid rgba(128, 128, 128, 0.45);
            border-radius: 8px;
            background: transparent;
            color: inherit;
            font-size: 14px;
            line-height: 20px;
            cursor: pointer;
            user-select: none;
            transition: background-color 0.15s, border-color 0.15s, color 0.15s;
        }

        .anigamerkit-toolbar-toggle .material-icons-round {
            font-size: 18px;
        }

        .anigamerkit-toolbar-toggle:hover:not(:disabled) {
            border-color: rgb(64, 195, 221);
        }

        .anigamerkit-toolbar-toggle:focus-visible {
            outline: 2px solid rgb(64, 195, 221);
            outline-offset: 2px;
        }

        /* Theme color of the Apply button; white text on it is only ~2.2:1, so use a deep teal (~7:1) */
        .anigamerkit-toolbar-toggle.is-active {
            border-color: rgb(64, 195, 221);
            background-color: rgb(64, 195, 221);
            color: rgb(6, 42, 51);
        }

        .anigamerkit-toolbar-toggle.is-active:hover:not(:disabled) {
            border-color: rgb(96, 208, 230);
            background-color: rgb(96, 208, 230);
        }

        .anigamerkit-toolbar-toggle:disabled {
            opacity: 0.5;
            cursor: default;
        }

        /* Positioned against the player, so it follows inline, floating and fullscreen layouts */
        #custom-input-box {
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            z-index: 2147483647 !important;
            width: min(520px, 80%);
            height: auto;
            box-sizing: border-box;
            margin: 0;
            padding: 12px 20px;
            border: 1px solid rgba(255, 255, 255, 0.18);
            border-radius: 999px;
            /* Plain black tint, strength set from the settings panel via applyDanmukuBoxOpacity */
            background: rgba(0, 0, 0, var(--anigamerkit-danmuku-box-alpha, 0.35));
            -webkit-backdrop-filter: none;
            backdrop-filter: none;
            box-shadow: none !important;
            outline: none !important;
            color: #fff;
            caret-color: #fff;
            font-size: 16px;
            line-height: 1.4;
            letter-spacing: 0.02em;
        }

        #custom-input-box::placeholder {
            color: rgba(255, 255, 255, 0.55);
            opacity: 1;
        }

        /* No focus highlight: same look whether or not the box is focused */
        #custom-input-box:focus {
            border-color: rgba(255, 255, 255, 0.18);
        }

        .anigamerkit-bgm-dialog {
            width: min(560px, calc(100vw - 32px));
            max-height: min(82vh, 720px);
            box-sizing: border-box;
            padding: 18px 20px;
            border: 1px solid #ccc;
            border-radius: 10px;
            background-color: #fff;
            color: #222;
            font-size: 14px;
            line-height: 1.5;
            box-shadow: 0 8px 28px rgba(0, 0, 0, 0.32);
            overflow-y: auto;
        }

        .anigamerkit-bgm-dialog::backdrop {
            background: rgba(0, 0, 0, 0.45);
        }

        .anigamerkit-bgm-dialog.is-dark {
            border-color: #4a4a4a;
            background-color: #262626;
            color: #eee;
        }

        .anigamerkit-bgm-title {
            margin: 0 0 12px;
            font-size: 19px;
            font-weight: bold;
        }

        .anigamerkit-bgm-section-title {
            font-size: 14px;
            font-weight: bold;
            margin-bottom: 8px;
        }

        .anigamerkit-bgm-card {
            padding: 12px;
            margin-bottom: 10px;
            border: 1px solid rgba(128, 128, 128, 0.3);
            border-radius: 8px;
        }

        .anigamerkit-bgm-tabs {
            display: flex;
            gap: 6px;
            margin-bottom: 12px;
            border-bottom: 1px solid rgba(128, 128, 128, 0.3);
            padding-bottom: 8px;
        }

        .anigamerkit-bgm-tab {
            padding: 6px 12px;
            border: 1px solid rgba(128, 128, 128, 0.4);
            border-radius: 6px;
            background: transparent;
            color: inherit;
            font-size: 13px;
            cursor: pointer;
        }

        .anigamerkit-bgm-tab.is-active {
            border-color: rgb(64, 195, 221);
            background-color: rgb(64, 195, 221);
            color: rgb(6, 42, 51);
            font-weight: bold;
        }

        .anigamerkit-bgm-row {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
            margin-top: 8px;
        }

        .anigamerkit-bgm-row.is-space-between,
        .anigamerkit-bgm-actions.is-space-between {
            justify-content: space-between;
        }

        .anigamerkit-bgm-field {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            margin-top: 8px;
        }

        .anigamerkit-bgm-check {
            display: flex;
            align-items: center;
            gap: 8px;
            margin-top: 8px;
            cursor: pointer;
            user-select: none;
        }

        .anigamerkit-bgm-check input {
            accent-color: rgb(64, 195, 221);
        }

        .anigamerkit-bgm-input,
        .anigamerkit-bgm-select {
            padding: 6px 8px;
            border: 1px solid rgba(128, 128, 128, 0.45);
            border-radius: 5px;
            background: transparent;
            color: inherit;
            font-size: 13px;
            box-sizing: border-box;
        }

        .anigamerkit-bgm-dialog.is-dark .anigamerkit-bgm-select option {
            background-color: #262626;
            color: #eee;
        }

        .anigamerkit-bgm-input.is-grow {
            flex: 1 1 200px;
            min-width: 0;
        }

        .anigamerkit-bgm-input.is-short {
            width: 76px;
        }

        .anigamerkit-bgm-btn {
            padding: 6px 12px;
            border: none;
            border-radius: 5px;
            background-color: rgb(64, 195, 221);
            color: rgb(6, 42, 51);
            font-size: 13px;
            font-weight: bold;
            cursor: pointer;
            white-space: nowrap;
        }

        .anigamerkit-bgm-btn:disabled {
            opacity: 0.55;
            cursor: default;
        }

        .anigamerkit-bgm-btn.is-secondary {
            border: 1px solid rgba(128, 128, 128, 0.45);
            background: transparent;
            color: inherit;
            font-weight: normal;
        }

        .anigamerkit-bgm-btn.is-danger {
            border: 1px solid rgba(220, 53, 69, 0.65);
            background: rgba(220, 53, 69, 0.14);
            color: rgb(220, 53, 69);
            font-weight: normal;
        }

        .anigamerkit-bgm-pill-link {
            display: inline-flex;
            align-items: center;
            padding: 4px 10px;
            border: 1px solid rgba(64, 195, 221, 0.55);
            border-radius: 999px;
            color: rgb(32, 148, 173);
            font-size: 12px;
            text-decoration: none;
        }

        .anigamerkit-bgm-dialog.is-dark .anigamerkit-bgm-pill-link {
            color: rgb(110, 214, 235);
        }

        .anigamerkit-bgm-link {
            color: rgb(32, 148, 173);
            text-decoration: none;
        }

        .anigamerkit-bgm-link:hover {
            text-decoration: underline;
        }

        .anigamerkit-bgm-link.is-heading {
            font-size: 16px;
            font-weight: bold;
        }

        .anigamerkit-bgm-dialog.is-dark .anigamerkit-bgm-link {
            color: rgb(110, 214, 235);
        }

        .anigamerkit-bgm-status {
            margin: 4px 0;
            font-size: 13px;
        }

        .anigamerkit-bgm-status.is-ok {
            color: rgb(40, 167, 69);
            font-weight: bold;
        }

        .anigamerkit-bgm-status.is-warn {
            color: rgb(210, 145, 0);
            font-weight: bold;
        }

        .anigamerkit-bgm-status.is-error {
            color: rgb(220, 53, 69);
            font-weight: bold;
        }

        .anigamerkit-bgm-muted {
            color: #888;
            font-size: 12px;
            margin: 4px 0;
        }

        .anigamerkit-bgm-ep-grid {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
            padding: 3px;
            max-height: 180px;
            overflow-y: auto;
        }

        .anigamerkit-bgm-season-groups {
            display: flex;
            flex-direction: column;
            gap: 10px;
            max-height: 280px;
            overflow-y: auto;
            padding-right: 2px;
        }

        .anigamerkit-bgm-season-group {
            padding: 8px;
            border: 1px solid rgba(128, 128, 128, 0.25);
            border-radius: 6px;
        }

        .anigamerkit-bgm-season-group.is-active {
            border-color: rgba(64, 195, 221, 0.65);
        }

        .anigamerkit-bgm-season-group .anigamerkit-bgm-ep-grid {
            max-height: none;
            overflow-y: visible;
        }

        .anigamerkit-bgm-season-header {
            display: flex;
            flex-wrap: wrap;
            align-items: baseline;
            justify-content: space-between;
            gap: 6px;
            margin-bottom: 6px;
            font-size: 12px;
            font-weight: bold;
        }

        .anigamerkit-bgm-ep-cell {
            min-width: 38px;
            padding: 4px 8px;
            border: 1px solid rgba(128, 128, 128, 0.45);
            border-radius: 5px;
            background: transparent;
            color: inherit;
            font-size: 12px;
            cursor: pointer;
        }

        .anigamerkit-bgm-ep-cell.is-done {
            border-color: rgb(64, 195, 221);
            background-color: rgb(64, 195, 221);
            color: rgb(6, 42, 51);
            font-weight: bold;
        }

        .anigamerkit-bgm-ep-cell.is-current {
            border-color: rgba(255, 193, 7, 0.9);
            box-shadow: 0 0 0 2px rgba(255, 193, 7, 0.9);
        }

        .anigamerkit-bgm-subject-header {
            display: flex;
            align-items: flex-start;
            gap: 12px;
        }

        .anigamerkit-bgm-subject-info,
        .anigamerkit-bgm-search-info {
            min-width: 0;
            flex: 1 1 auto;
        }

        .anigamerkit-bgm-thumb,
        .anigamerkit-bgm-thumb-placeholder {
            flex-shrink: 0;
            border-radius: 5px;
            background-color: rgba(128, 128, 128, 0.2);
        }

        .anigamerkit-bgm-thumb {
            display: block;
            object-fit: cover;
        }

        .anigamerkit-bgm-thumb-placeholder {
            display: flex;
            align-items: center;
            justify-content: center;
            color: #888;
            font-size: 10px;
            font-weight: bold;
            letter-spacing: 0.04em;
        }

        .anigamerkit-bgm-thumb.is-small,
        .anigamerkit-bgm-thumb-placeholder.is-small {
            width: 42px;
            height: 58px;
        }

        .anigamerkit-bgm-thumb.is-medium,
        .anigamerkit-bgm-thumb-placeholder.is-medium {
            width: 56px;
            height: 78px;
        }

        .anigamerkit-bgm-search-results,
        .anigamerkit-bgm-history-list {
            display: flex;
            flex-direction: column;
            gap: 6px;
            margin-top: 8px;
            max-height: 260px;
            overflow-y: auto;
        }

        .anigamerkit-bgm-search-item {
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 8px 10px;
            border: 1px solid rgba(128, 128, 128, 0.35);
            border-radius: 6px;
            background: transparent;
            color: inherit;
            text-align: left;
            cursor: pointer;
        }

        .anigamerkit-bgm-search-title {
            font-weight: bold;
        }

        .anigamerkit-bgm-search-item:hover:not(:disabled) {
            border-color: rgb(64, 195, 221);
            background-color: rgba(64, 195, 221, 0.14);
        }

        .anigamerkit-bgm-history-wrap {
            margin-top: 8px;
        }

        .anigamerkit-bgm-history-item {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 6px 8px;
            border: 1px solid rgba(128, 128, 128, 0.25);
            border-radius: 6px;
        }

        .anigamerkit-bgm-history-info {
            min-width: 0;
            flex: 1 1 auto;
        }

        .anigamerkit-bgm-badge {
            flex-shrink: 0;
            padding: 2px 8px;
            border-radius: 999px;
            font-size: 11px;
            border: 1px solid rgba(128, 128, 128, 0.4);
        }

        .anigamerkit-bgm-badge.is-synced {
            border-color: rgba(40, 167, 69, 0.6);
            color: rgb(40, 167, 69);
        }

        .anigamerkit-bgm-badge.is-pending {
            border-color: rgba(255, 193, 7, 0.7);
            color: rgb(210, 145, 0);
        }

        .anigamerkit-bgm-badge.is-unmatched {
            border-color: rgba(220, 53, 69, 0.6);
            color: rgb(220, 53, 69);
        }

        .anigamerkit-bgm-actions {
            display: flex;
            flex-wrap: wrap;
            justify-content: flex-end;
            gap: 8px;
            margin-top: 12px;
        }

        .anigamerkit-bgm-actions-group {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
        }

        .anigamerkit-comments-layout {
            display: grid;
            grid-template-columns: minmax(0, 680px) minmax(0, 1fr);
            gap: 24px;
            align-items: start;
            box-sizing: border-box;
        }

        .anigamerkit-comments-left {
            min-width: 0;
        }

        .anigamerkit-comments-left > .container-player {
            max-width: none;
            margin-left: 0;
            margin-right: 0;
            padding-left: 0;
            padding-right: 0;
        }

        .anigamerkit-bgm-comments-panel {
            min-width: 0;
            color: var(--text-default-color, #222);
            font-size: 14px;
            line-height: 1.55;
        }

        .anigamerkit-bgm-comments-panel.is-dark {
            color: var(--text-default-color, #e6e6e6);
        }

        .anigamerkit-bgm-comments-heading {
            display: flex;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 8px 12px;
            min-height: 46px;
            margin-bottom: 16px;
        }

        .anigamerkit-bgm-comments-heading-left {
            display: flex;
            align-items: baseline;
            flex-wrap: wrap;
            gap: 8px;
            min-width: 0;
        }

        .anigamerkit-bgm-comments-title {
            font-size: 20px;
            font-weight: bold;
            line-height: 1.3;
        }

        .anigamerkit-bgm-comments-subject-link {
            color: var(--text-secondary-color, #8c8c8c);
            font-size: 13px;
            text-decoration: none;
            max-width: 340px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .anigamerkit-bgm-comments-subject-link:hover {
            color: rgb(64, 195, 221);
            text-decoration: underline;
        }

        .anigamerkit-bgm-comments-actions {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 6px;
        }

        .anigamerkit-bgm-comments-action {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            padding: 5px 10px;
            border: 1px solid rgba(128, 128, 128, 0.4);
            border-radius: 5px;
            background: transparent;
            color: inherit;
            font-size: 12px;
            line-height: 1.2;
            text-decoration: none;
            cursor: pointer;
            white-space: nowrap;
        }

        .anigamerkit-bgm-comments-action:hover:not(:disabled) {
            border-color: rgb(64, 195, 221);
            color: rgb(64, 195, 221);
        }

        .anigamerkit-bgm-comments-action:disabled {
            opacity: 0.55;
            cursor: default;
        }

        .anigamerkit-bgm-comments-action.is-primary {
            border-color: rgb(64, 195, 221);
            background-color: rgba(64, 195, 221, 0.16);
            color: rgb(32, 148, 173);
            font-weight: bold;
        }

        .anigamerkit-bgm-comments-panel.is-dark .anigamerkit-bgm-comments-action.is-primary {
            color: rgb(110, 214, 235);
        }

        .anigamerkit-bgm-comments-action.is-active {
            border-color: rgb(64, 195, 221);
            background-color: rgba(64, 195, 221, 0.22);
        }

        .anigamerkit-bgm-comments-card {
            background-color: var(--anime-background-elevated, #ffffff);
            border-radius: 4px;
            border: 1px solid var(--seperator-transparent, rgba(128, 128, 128, 0.2));
        }

        .anigamerkit-bgm-comments-panel.is-dark .anigamerkit-bgm-comments-card {
            background-color: var(--anime-background-elevated, #1e1e1e);
        }

        .anigamerkit-bgm-comments-subbar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 8px;
            padding: 10px 16px;
            border-bottom: 1px solid var(--seperator-transparent, rgba(128, 128, 128, 0.2));
        }

        .anigamerkit-bgm-comments-api-status {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 7px 16px;
            font-size: 12px;
            border-bottom: 1px solid var(--seperator-transparent, rgba(128, 128, 128, 0.2));
        }

        .anigamerkit-bgm-comments-api-status.is-ok {
            background-color: rgba(40, 167, 69, 0.1);
            color: rgb(40, 167, 69);
        }

        .anigamerkit-bgm-comments-api-status.is-warn {
            background-color: rgba(255, 193, 7, 0.14);
            color: rgb(185, 125, 0);
        }

        .anigamerkit-bgm-comments-panel.is-dark .anigamerkit-bgm-comments-api-status.is-warn {
            color: rgb(245, 194, 66);
        }

        .anigamerkit-bgm-comments-api-status.is-error {
            background-color: rgba(220, 53, 69, 0.12);
            color: rgb(220, 53, 69);
        }

        .anigamerkit-bgm-comments-api-dismiss {
            flex-shrink: 0;
            padding: 0 4px;
            border: none;
            background: transparent;
            color: inherit;
            font-size: 15px;
            line-height: 1;
            cursor: pointer;
            opacity: 0.75;
        }

        .anigamerkit-bgm-comments-api-dismiss:hover {
            opacity: 1;
        }

        .anigamerkit-bgm-comments-count {
            font-size: 13px;
            color: var(--text-secondary-color, #8c8c8c);
        }

        .anigamerkit-bgm-comments-controls {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 8px;
        }

        .anigamerkit-bgm-comments-select {
            max-width: 240px;
            padding: 4px 8px;
            border: 1px solid rgba(128, 128, 128, 0.35);
            border-radius: 4px;
            background-color: var(--anime-background-base, transparent);
            color: inherit;
            font-size: 12px;
            cursor: pointer;
        }

        .anigamerkit-bgm-comments-matcher {
            display: flex;
            flex-direction: column;
            gap: 8px;
            padding: 12px 16px;
            border-bottom: 1px solid var(--seperator-transparent, rgba(128, 128, 128, 0.2));
            background-color: rgba(128, 128, 128, 0.06);
        }

        .anigamerkit-bgm-comments-list {
            padding: 4px 16px 12px;
        }

        .anigamerkit-bgm-comments-empty {
            padding: 24px 8px;
            text-align: center;
            color: var(--text-secondary-color, #8c8c8c);
            font-size: 13px;
        }

        .anigamerkit-bgm-comments-empty.is-error {
            color: rgb(220, 53, 69);
        }

        .anigamerkit-bgm-comment-item {
            padding: 12px 0;
            border-bottom: 1px solid var(--seperator-transparent, rgba(128, 128, 128, 0.2));
        }

        .anigamerkit-bgm-comment-item:last-of-type {
            border-bottom: none;
        }

        .anigamerkit-bgm-comment-row {
            display: flex;
            align-items: flex-start;
            gap: 12px;
        }

        .anigamerkit-bgm-avatar-wrap {
            flex-shrink: 0;
            width: 36px;
            height: 36px;
            border-radius: 50%;
            overflow: hidden;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            background-color: rgba(128, 128, 128, 0.25);
            text-decoration: none;
        }

        .anigamerkit-bgm-avatar-wrap.is-small {
            width: 28px;
            height: 28px;
        }

        .anigamerkit-bgm-avatar {
            width: 100%;
            height: 100%;
            object-fit: cover;
            display: block;
        }

        .anigamerkit-bgm-avatar-fallback {
            font-size: 13px;
            font-weight: bold;
            color: #fff;
        }

        .anigamerkit-bgm-comment-body {
            min-width: 0;
            flex: 1 1 auto;
        }

        .anigamerkit-bgm-comment-meta {
            display: flex;
            align-items: baseline;
            justify-content: space-between;
            gap: 8px;
            margin-bottom: 4px;
        }

        .anigamerkit-bgm-author {
            font-weight: bold;
            font-size: 13px;
            color: inherit;
            text-decoration: none;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .anigamerkit-bgm-author:hover {
            color: rgb(64, 195, 221);
            text-decoration: underline;
        }

        .anigamerkit-bgm-meta-right {
            display: inline-flex;
            align-items: center;
            gap: 8px;
            flex-shrink: 0;
        }

        .anigamerkit-bgm-time,
        .anigamerkit-bgm-floor {
            font-size: 12px;
            color: var(--text-secondary-color, #8c8c8c);
            white-space: nowrap;
        }

        .anigamerkit-bgm-comment-content {
            word-break: break-word;
            overflow-wrap: anywhere;
            font-size: 14px;
            line-height: 1.6;
        }

        .anigamerkit-bgm-deleted {
            color: var(--text-secondary-color, #8c8c8c);
            font-style: italic;
            font-size: 13px;
        }

        .anigamerkit-bgm-comment-link {
            color: rgb(32, 148, 173);
            text-decoration: none;
        }

        .anigamerkit-bgm-comments-panel.is-dark .anigamerkit-bgm-comment-link {
            color: rgb(110, 214, 235);
        }

        .anigamerkit-bgm-comment-link:hover {
            text-decoration: underline;
        }

        .anigamerkit-bgm-comment-img-link {
            display: inline-block;
            max-width: 100%;
            margin: 6px 0;
        }

        .anigamerkit-bgm-comment-img {
            display: block;
            max-width: 100%;
            max-height: 220px;
            border-radius: 6px;
            object-fit: contain;
        }

        .anigamerkit-bgm-smile {
            width: 21px;
            height: 21px;
            vertical-align: -4px;
            display: inline-block;
            margin: 0 1px;
        }

        .anigamerkit-bgm-quote {
            margin: 6px 0;
            padding: 6px 10px;
            border-left: 3px solid rgba(64, 195, 221, 0.7);
            background-color: rgba(128, 128, 128, 0.12);
            border-radius: 0 4px 4px 0;
            font-size: 13px;
            color: var(--text-secondary-color, #8c8c8c);
        }

        .anigamerkit-bgm-code {
            padding: 1px 5px;
            border-radius: 3px;
            background-color: rgba(128, 128, 128, 0.2);
            font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
            font-size: 12px;
        }

        .anigamerkit-bgm-mask {
            display: inline;
            padding: 0 4px;
            border-radius: 3px;
            background-color: #444;
            color: transparent;
            cursor: pointer;
            user-select: none;
            transition: background-color 0.15s, color 0.15s;
        }

        .anigamerkit-bgm-mask a,
        .anigamerkit-bgm-mask img {
            opacity: 0;
            pointer-events: none;
        }

        .anigamerkit-bgm-mask.is-revealed {
            background-color: rgba(128, 128, 128, 0.22);
            color: inherit;
            user-select: text;
        }

        .anigamerkit-bgm-mask.is-revealed a,
        .anigamerkit-bgm-mask.is-revealed img {
            opacity: 1;
            pointer-events: auto;
        }

        .anigamerkit-bgm-reactions {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 6px;
            margin-top: 8px;
        }

        .anigamerkit-bgm-reaction-pill {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 2px 8px;
            border: 1px solid rgba(128, 128, 128, 0.32);
            border-radius: 999px;
            background-color: rgba(128, 128, 128, 0.08);
            color: inherit;
            font-size: 12px;
            line-height: 1.4;
            cursor: pointer;
        }

        .anigamerkit-bgm-reaction-pill:hover:not(:disabled) {
            border-color: rgb(64, 195, 221);
        }

        .anigamerkit-bgm-reaction-pill.is-mine {
            border-color: rgb(64, 195, 221);
            background-color: rgba(64, 195, 221, 0.2);
            color: rgb(32, 148, 173);
            font-weight: bold;
        }

        .anigamerkit-bgm-comments-panel.is-dark .anigamerkit-bgm-reaction-pill.is-mine {
            color: rgb(110, 214, 235);
        }

        .anigamerkit-bgm-reaction-pill:disabled,
        .anigamerkit-bgm-reaction-add:disabled {
            opacity: 0.55;
            cursor: default;
        }

        .anigamerkit-bgm-reaction-img {
            width: 18px;
            height: 18px;
            display: block;
        }

        .anigamerkit-bgm-reaction-add-wrap {
            position: relative;
            display: inline-flex;
        }

        .anigamerkit-bgm-reaction-add {
            width: 24px;
            height: 24px;
            padding: 0;
            border: 1px dashed rgba(128, 128, 128, 0.45);
            border-radius: 999px;
            background: transparent;
            color: var(--text-secondary-color, #8c8c8c);
            font-size: 14px;
            line-height: 1;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            justify-content: center;
        }

        .anigamerkit-bgm-reaction-add:hover:not(:disabled) {
            border-color: rgb(64, 195, 221);
            color: rgb(64, 195, 221);
        }

        .anigamerkit-bgm-reaction-picker {
            position: absolute;
            bottom: calc(100% + 6px);
            left: 0;
            z-index: 40;
            display: grid;
            grid-template-columns: repeat(6, 30px);
            gap: 4px;
            padding: 6px;
            border: 1px solid rgba(128, 128, 128, 0.35);
            border-radius: 8px;
            background-color: var(--anime-background-elevated, #2a2a2a);
            box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
        }

        .anigamerkit-bgm-reaction-option {
            width: 30px;
            height: 30px;
            padding: 0;
            border: 1px solid transparent;
            border-radius: 6px;
            background: transparent;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            justify-content: center;
        }

        .anigamerkit-bgm-reaction-option:hover {
            background-color: rgba(64, 195, 221, 0.2);
            border-color: rgba(64, 195, 221, 0.7);
        }

        .anigamerkit-bgm-reaction-option.is-mine {
            background-color: rgba(64, 195, 221, 0.26);
            border-color: rgb(64, 195, 221);
        }

        .anigamerkit-bgm-reaction-option img {
            width: 21px;
            height: 21px;
            display: block;
        }

        .anigamerkit-bgm-replies {
            margin-top: 8px;
            margin-left: 48px;
            padding-left: 12px;
            border-left: 2px solid var(--seperator-transparent, rgba(128, 128, 128, 0.25));
            display: flex;
            flex-direction: column;
            gap: 10px;
        }

        .anigamerkit-bgm-reply-item {
            display: flex;
            align-items: flex-start;
            gap: 8px;
        }

        .anigamerkit-bgm-replies-toggle,
        .anigamerkit-bgm-comments-more {
            padding: 6px 10px;
            border: none;
            border-radius: 4px;
            background: transparent;
            color: rgb(32, 148, 173);
            font-size: 13px;
            font-weight: bold;
            cursor: pointer;
            text-align: left;
        }

        .anigamerkit-bgm-comments-panel.is-dark .anigamerkit-bgm-replies-toggle,
        .anigamerkit-bgm-comments-panel.is-dark .anigamerkit-bgm-comments-more {
            color: rgb(110, 214, 235);
        }

        .anigamerkit-bgm-comments-more {
            display: block;
            width: 100%;
            text-align: center;
            margin-top: 8px;
            border: 1px solid rgba(128, 128, 128, 0.25);
        }

        .anigamerkit-bgm-comments-more:hover,
        .anigamerkit-bgm-replies-toggle:hover {
            background-color: rgba(64, 195, 221, 0.12);
        }

        @media (max-width: 1080px) {
            .anigamerkit-comments-layout {
                grid-template-columns: minmax(0, 1fr);
                gap: 20px;
            }
        }
    `;
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
}

/**
 * Filter the page based on URL patterns and apply settings.
 * @param {Object} DEFAULT_SETTINGS - An object containing user's settings for the script
 * @returns {void}
 **/
function filterPage(DEFAULT_SETTINGS) {

    const currentUrl = new URL(window.location.href);
    const pageType = getPageType(currentUrl);

    if (pageType === 'home') {
        if (GM_getValue('autoExpandMenu', DEFAULT_SETTINGS.autoExpandMenu)) {
            triggerShowMoreButton();
        }
    } else if (pageType === 'video') {
        initializePlayerToolbar(DEFAULT_SETTINGS);
        if (typeof initializeBangumiSync === 'function') {
            initializeBangumiSync(DEFAULT_SETTINGS);
        }
        if (typeof initializeBangumiComments === 'function') {
            initializeBangumiComments(DEFAULT_SETTINGS);
        }

        if (GM_getValue('showVideoPoster', DEFAULT_SETTINGS.showVideoPoster)) {
            showVideoPoster();
        }

        if (GM_getValue('enableFloatingVideo', DEFAULT_SETTINGS.enableFloatingVideo)) {
            initializeFloatingVideo(() => GM_getValue(
                'floatingVideoWidthPercent',
                DEFAULT_SETTINGS.floatingVideoWidthPercent
            ));
        }

        if (GM_getValue('enableCenteredDanmukuBox', DEFAULT_SETTINGS.enableCenteredDanmukuBox)) {
            applyDanmukuBoxOpacity(GM_getValue('danmukuBoxOpacity', DEFAULT_SETTINGS.danmukuBoxOpacity));
            document.addEventListener('fullscreenchange', attachDanmukuBoxToPlayer);
            document.addEventListener('keydown', toggleDanmukuBox, true);
        }

        if (GM_getValue('enableSkipVideo', DEFAULT_SETTINGS.enableSkipVideo)) {
            const skipDuration = GM_getValue('skipDuration', DEFAULT_SETTINGS.skipDuration);
            const skipHandler = (event) => skipVideo(event, skipDuration);
            document.addEventListener('keydown', skipHandler, true);
        }

    } else if (pageType === 'payment') {
        if (GM_getValue('enableAutoInputPaymentInfo', DEFAULT_SETTINGS.enableAutoInputPaymentInfo)) {
            const phoneBarcode = GM_getValue('phoneBarcode', null);
            waitForElement('input.checkBtns, .payment-form-invoice').then(() => {
                autoInputPaymentInfo(phoneBarcode);
            });
        }
    }
}

function getPageType(url) {
    const hasNumericParam = (name) => /^\d+$/.test(url.searchParams.get(name) || '');

    if (url.pathname === '/') {
        return 'home';
    }
    if (url.pathname === '/animeVideo.php' && hasNumericParam('sn')) {
        return 'video';
    }
    if (url.pathname.startsWith('/party')) {
        return 'video';
    }
    if (url.pathname === '/animePay2.php' && hasNumericParam('itemSn')) {
        return 'payment';
    }
    return 'unknown';
}

function triggerShowMoreButton() {
    // The site binds the button's click handler late, so a click before window load does nothing
    onWindowLoad(() => {
        waitForElement('.btn-show-more').then((showMoreBtn) => {
            if (showMoreBtn) {
                showMoreBtn.click();
            } else {
                console.error('Button with class "btn-show-more" not found.');
            }
        });
    });
}

function showVideoPoster() {
    // Hide R18 overlays with a stylesheet instead of watching every DOM mutation
    const style = document.createElement('style');
    style.textContent = '.R18 { display: none !important; }';
    document.head.appendChild(style);

    // Auto agree to adult check; delegated so it also works for a video added later
    document.addEventListener('click', (event) => {
        if (event.button !== 0 || !event.target?.closest?.('video')) {
            return;
        }
        const agreeBtn = document.getElementById('adult');
        if (agreeBtn) {
            agreeBtn.click();
        }
    }, true);

    // Right-click on the player: copy the poster image or URL
    initializePosterMenu();

    // Show the next episode's poster after an in-page episode switch
    initializeEpisodePoster();
}

function skipVideo(event, duration) {
    // Match the physical key: Shift + 1 types '!' or other symbols depending on the keyboard layout
    if (event.code !== 'Digit1' || !event.shiftKey
        || hasCommandModifier(event) || isEditableTarget(event.target)) {
        return;
    }

    const video = document.querySelector('video');
    const seconds = parseInt(duration, 10);
    if (!video || !Number.isFinite(video.duration) || video.duration <= 10 || !Number.isFinite(seconds)) {
        return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    video.currentTime += seconds;
}

function autoInputPaymentInfo(phoneBarcode = null) {

    const invoiceChoice = document.querySelector('.payment-form-invoice');
    if (invoiceChoice) {
        const noDonateInvoice = document.querySelector('#e2');
        if (noDonateInvoice) {
            noDonateInvoice.click();
        }
        const invoiceTypeSelect = document.querySelector('select.anime-select--invoice');
        if (invoiceTypeSelect) {
            invoiceTypeSelect.value = '3';
            invoiceTypeSelect.dispatchEvent(new Event('change', { bubbles: true }));
            if (phoneBarcode) {
                // The barcode field may only render after the select's change handler runs
                waitForElement('input[name="cell-cardno"]', 3000).then((phoneBarcodeInput) => {
                    if (phoneBarcodeInput) {
                        setInputValue(phoneBarcodeInput, phoneBarcode);
                    }
                });
            }
        }
    }

    // auto check all checkboxes
    const checkBoxList = document.querySelectorAll('input.checkBtns');
    checkBoxList.forEach(checkbox => {
        if (!checkbox.checked) {
            checkbox.checked = true;
            checkbox.dispatchEvent(new Event('change', { bubbles: true }));
        }
    });
}

function showFloatingMessage(message, duration = 2000, position = 'bottom-center') {

    const existingMsg = document.getElementById('floatingMessage');
    if (existingMsg) {
        existingMsg.parentNode.removeChild(existingMsg);
    }

    const msg = document.createElement('div');
    msg.id = 'floatingMessage';
    msg.textContent = message;
    msg.style.position = 'fixed';
    msg.style.fontSize = '24px';
    msg.style.fontWeight = 'bold';
    msg.style.padding = '20px';
    msg.style.backgroundColor = 'rgba(0, 0, 0, 0.8)';
    msg.style.color = 'white';
    msg.style.borderRadius = '10px';
    msg.style.zIndex = '2147483647';
    msg.style.pointerEvents = 'none';
    msg.style.opacity = '0';
    msg.style.transition = 'opacity 0.3s';

    // In fullscreen only the fullscreen element's subtree is rendered
    (document.fullscreenElement || document.documentElement).appendChild(msg);

    switch (position) {
        case 'bottom-center':
            msg.style.bottom = '20px';
            msg.style.left = '50%';
            msg.style.transform = 'translateX(-50%)';
            break;
        case 'bottom-right':
            msg.style.bottom = '20px';
            msg.style.right = '5%';
            msg.style.transform = 'none';
            break;
        case 'bottom-left':
            msg.style.bottom = '20px';
            msg.style.left = '5%';
            msg.style.transform = 'none';
            break;
        case 'video-bottom-right': {
            const video = document.querySelector('video');
            if (video) {
                const videoRect = video.getBoundingClientRect();
                msg.style.top = `${Math.max(0, videoRect.bottom - msg.offsetHeight - 20)}px`;
                msg.style.left = `${Math.max(0, videoRect.right - msg.offsetWidth - 20)}px`;
                msg.style.transform = 'none';
                break;
            }
            msg.style.bottom = '20px';
            msg.style.left = '50%';
            msg.style.transform = 'translateX(-50%)';
            break;
        }
        default:
            msg.style.bottom = '20px';
            msg.style.left = '50%';
            msg.style.transform = 'translateX(-50%)';
            break;
    }



    // Trigger the fade-in effect
    requestAnimationFrame(() => {
        msg.style.opacity = '1';
    });

    // Trigger the fade-out effect after 2 seconds (2000 ms)
    setTimeout(() => {
        msg.style.opacity = '0';
    }, duration);

    // Remove the message from the DOM after the fade-out completes
    setTimeout(() => {
        if (msg && msg.parentNode) {
            msg.parentNode.removeChild(msg);
        }
    }, duration + 500); // Total duration (fade-in + visible + fade-out)
}

function getCookie(name) {
    const value = `; ${document.cookie}`;
    const parts = value.split(`; ${name}=`);
    if (parts.length >= 2) {
        return parts[1].split(';').shift();
    }
    return null;
}
