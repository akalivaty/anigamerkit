'use strict';

const SETTINGS_SCHEMA = [
    {
        key: 'autoExpandMenu',
        checkboxId: 'autoExpandMenuCheckbox',
        label: '首頁自動展開更多影片'
    },
    {
        key: 'showVideoPoster',
        checkboxId: 'showVideoPosterCheckbox',
        label: '影片頁面顯示封面圖，右鍵可複製封面或當前畫面'
    },
    {
        key: 'enableFloatingVideo',
        checkboxId: 'floatingVideoCheckbox',
        label: '影片捲出畫面時顯示浮動播放器，寬度 (視窗 %)',
        input: {
            key: 'floatingVideoWidthPercent',
            id: 'floatingVideoWidthPercent',
            type: 'number',
            min: 10,
            max: 100,
            placeholder: '寬度 %'
        }
    },
    {
        key: 'enableCenteredDanmukuBox',
        checkboxId: 'centeredDanmukuBoxCheckbox',
        label: '啟用浮動彈幕輸入框 (Tab)，不透明度',
        input: {
            key: 'danmukuBoxOpacity',
            id: 'danmukuBoxOpacity',
            type: 'range',
            min: 0,
            max: 100,
            unit: '%',
            // Preview on the open box while dragging; Apply saves it
            onInput: (value) => applyDanmukuBoxOpacity(value)
        }
    },
    {
        key: 'enableSkipVideo',
        checkboxId: 'enableSkipVideoCheckbox',
        label: '啟用跳過秒數 (Shift + 1)',
        input: {
            key: 'skipDuration',
            id: 'skipDuration',
            type: 'number',
            min: 1,
            placeholder: '輸入跳過秒數'
        }
    },
    {
        key: 'enableSpeedControlShortcut',
        checkboxId: 'speedControlShortcutCheckbox',
        label: '啟用速度調整快捷鍵 (Shift + >/<)'
    },
    {
        key: 'enableAutoInputPaymentInfo',
        checkboxId: 'autoInputPaymentInfoCheckbox',
        label: '付費自動勾選同意 & 填入發票資訊',
        input: {
            key: 'phoneBarcode',
            id: 'phoneBarcode',
            type: 'text',
            uppercase: true,
            placeholder: '輸入載具條碼'
        }
    },
    {
        key: 'enableBangumiSync',
        checkboxId: 'enableBangumiSyncCheckbox',
        label: '啟用 Bangumi 觀看進度同步',
        button: {
            id: 'bangumiSettingsBtn',
            label: '設定／登入',
            onClick: (DEFAULT_SETTINGS) => openBangumiSettingsDialog(DEFAULT_SETTINGS)
        }
    },
    {
        key: 'enableBangumiComments',
        checkboxId: 'enableBangumiCommentsCheckbox',
        label: '留言板右側顯示 Bangumi 單集討論'
    }
];

function createFloatingButton(DEFAULT_SETTINGS) {
    const settingBtn = document.createElement('button');
    settingBtn.type = 'button';
    settingBtn.id = 'settingBtn';
    settingBtn.title = 'AniGamerKit 設定';
    settingBtn.textContent = '+';
    settingBtn.style.fontWeight = 'bold';
    settingBtn.style.position = 'fixed';
    settingBtn.style.bottom = '20px';
    settingBtn.style.right = '20px';
    settingBtn.style.width = '40px';
    settingBtn.style.height = '40px';
    settingBtn.style.padding = '0';
    settingBtn.style.backgroundColor = 'rgba(255, 255, 255, 0.9)';
    settingBtn.style.color = 'rgba(64, 195, 221, 0.9)';
    settingBtn.style.border = 'none';
    settingBtn.style.borderRadius = '50%';
    settingBtn.style.cursor = 'pointer';
    settingBtn.style.zIndex = '2147483647';
    settingBtn.style.fontSize = '24px';
    settingBtn.style.display = 'flex';
    settingBtn.style.alignItems = 'center';
    settingBtn.style.justifyContent = 'center';
    settingBtn.style.transition = 'transform 0.3s';

    settingBtn.onclick = () => toggleSettingsPanel(DEFAULT_SETTINGS);

    document.body.appendChild(settingBtn);
}

function toggleSettingsPanel(DEFAULT_SETTINGS) {
    const settingBtn = document.querySelector('#settingBtn');
    const settingPanel = document.getElementById('setting-panel');
    if (!settingBtn) {
        return;
    }

    if (settingPanel) {
        settingBtn.style.transform = 'rotate(-360deg)';
        // Drop the id now so a click during the fade-out opens a fresh panel
        settingPanel.removeAttribute('id');
        settingPanel.classList.remove('is-visible');
        // Revert any unsaved slider preview when closing without Apply
        applyDanmukuBoxOpacity(GM_getValue('danmukuBoxOpacity', DEFAULT_SETTINGS.danmukuBoxOpacity));

        setTimeout(() => {
            settingPanel.remove();
        }, 500);
    } else {
        settingBtn.style.transform = 'rotate(360deg)';
        createSettingsPanel(DEFAULT_SETTINGS, isCookieFlagEnabled(getCookie('ANIME_dark_theme')));
    }
}

/**
 * Create a settings panel with user options.
 * @param {Object} DEFAULT_SETTINGS - An object containing default settings for the script
 * @param {boolean} isDarkMode - A boolean indicating if the dark theme is enabled
 **/
function createSettingsPanel(DEFAULT_SETTINGS, isDarkMode) {
    const settingPanel = document.createElement('div');
    settingPanel.id = 'setting-panel';
    settingPanel.className = 'anigamerkit-settings-panel';

    const title = document.createElement('h3');
    title.className = 'anigamerkit-settings-title';
    if (isDarkMode) {
        title.classList.add('anigamerkit-settings-dark-text');
    }
    title.textContent = 'Settings';
    settingPanel.appendChild(title);

    const optionContainer = createOptionContainer();
    const optionControls = SETTINGS_SCHEMA.map((setting) => {
        const viewModel = {
            ...setting,
            checked: GM_getValue(setting.key, DEFAULT_SETTINGS[setting.key]),
            input: setting.input ? {
                ...setting.input,
                value: GM_getValue(setting.input.key, DEFAULT_SETTINGS[setting.input.key])
            } : null
        };
        const control = createOption(viewModel, isDarkMode, DEFAULT_SETTINGS);
        optionContainer.appendChild(control.container);
        return control;
    });

    settingPanel.appendChild(optionContainer);

    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.textContent = 'Apply';
    applyBtn.className = 'anigamerkit-settings-apply';

    applyBtn.onclick = () => {
        optionControls.forEach((control) => saveOption(control, DEFAULT_SETTINGS));
        window.dispatchEvent(new Event('anigamerkit:settings-saved'));
        showFloatingMessage('已儲存設定，重新整理頁面後生效');
    };

    settingPanel.appendChild(applyBtn);
    document.body.appendChild(settingPanel);

    requestAnimationFrame(() => {
        settingPanel.classList.add('is-visible');
    });
}

function createOptionContainer() {
    const optionContainer = document.createElement('div');
    optionContainer.className = 'anigamerkit-settings-options';
    return optionContainer;
}

/**
 * Create a checkbox option with a label and an optional input box.
 * @param {Object} setting - Settings schema entry with its stored values
 * @param {boolean} isDarkMode - A boolean indicating if the dark theme is enabled
 * @return {Object} The rendered controls and their schema entry
 **/
function createOption(setting, isDarkMode, DEFAULT_SETTINGS) {
    const container = document.createElement('div');
    container.className = 'anigamerkit-settings-option';

    const checkBox = document.createElement('input');
    checkBox.id = setting.checkboxId;
    checkBox.type = 'checkbox';
    checkBox.checked = setting.checked;
    checkBox.className = 'anigamerkit-settings-checkbox';

    const label = document.createElement('label');
    label.className = 'anigamerkit-settings-label';
    if (isDarkMode) {
        label.classList.add('anigamerkit-settings-dark-text');
    }
    label.textContent = setting.label;
    label.htmlFor = setting.checkboxId;

    container.appendChild(checkBox);
    container.appendChild(label);

    let inputBox = null;
    if (setting.input) {
        inputBox = document.createElement('input');
        inputBox.id = setting.input.id;
        inputBox.type = setting.input.type;
        inputBox.value = setting.input.value ?? '';
        if (setting.input.placeholder) {
            inputBox.placeholder = setting.input.placeholder;
        }
        inputBox.className = 'anigamerkit-settings-input';
        inputBox.autocomplete = 'off';

        if (setting.input.type === 'number') {
            inputBox.min = setting.input.min;
            if (setting.input.max !== undefined) {
                inputBox.max = setting.input.max;
            }
            inputBox.step = '1';
        }
        if (setting.input.type === 'range') {
            inputBox.className = 'anigamerkit-settings-range';
            inputBox.min = setting.input.min;
            inputBox.max = setting.input.max;
            inputBox.step = '1';
            inputBox.value = setting.input.value ?? '';

            const valueLabel = document.createElement('span');
            valueLabel.className = 'anigamerkit-settings-range-value';
            if (isDarkMode) {
                valueLabel.classList.add('anigamerkit-settings-dark-text');
            }
            const showValue = () => {
                valueLabel.textContent = `${inputBox.value}${setting.input.unit ?? ''}`;
            };
            showValue();
            inputBox.addEventListener('input', () => {
                showValue();
                setting.input.onInput?.(Number(inputBox.value));
            });

            container.appendChild(inputBox);
            container.appendChild(valueLabel);
            return { setting, container, checkBox, inputBox };
        }
        if (setting.input.uppercase) {
            inputBox.addEventListener('input', () => {
                const upper = inputBox.value.toUpperCase();
                if (upper !== inputBox.value) {
                    const start = inputBox.selectionStart;
                    const end = inputBox.selectionEnd;
                    inputBox.value = upper;
                    if (start !== null && end !== null) {
                        inputBox.setSelectionRange(start, end);
                    }
                }
            });
        }

        container.appendChild(inputBox);
    }

    if (setting.button) {
        const actionBtn = document.createElement('button');
        actionBtn.type = 'button';
        actionBtn.id = setting.button.id;
        actionBtn.className = 'anigamerkit-settings-action-btn';
        actionBtn.textContent = setting.button.label;
        actionBtn.addEventListener('click', () => setting.button.onClick?.(DEFAULT_SETTINGS));
        container.appendChild(actionBtn);
    }

    return { setting, container, checkBox, inputBox };
}

function saveOption(control, DEFAULT_SETTINGS) {
    const { setting, checkBox, inputBox } = control;
    GM_setValue(setting.key, checkBox.checked);

    if (!setting.input || !inputBox) {
        return;
    }

    const inputSetting = setting.input;
    const previousValue = GM_getValue(inputSetting.key, DEFAULT_SETTINGS[inputSetting.key]);
    const rawValue = inputBox.value.trim();
    let value = rawValue;

    if (inputSetting.type === 'number' || inputSetting.type === 'range') {
        const numericValue = Number(rawValue);
        const withinMax = inputSetting.max === undefined || numericValue <= inputSetting.max;
        value = rawValue !== '' && Number.isInteger(numericValue) && numericValue >= inputSetting.min && withinMax
            ? numericValue
            : previousValue;
    } else if (inputSetting.uppercase && rawValue) {
        value = rawValue.toUpperCase();
    }

    GM_setValue(inputSetting.key, value);
    inputBox.value = value;
}
