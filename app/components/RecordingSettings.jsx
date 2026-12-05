import React, { useEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { cleanError, echoCancellationValue, languageName, languageOptions } from '../format.mjs';
import {
  chooseLanguage,
  languageWrites,
  maxMeetingLanguages,
  meetingLanguages,
  removeLanguage,
} from '../language-arbiter.mjs';
import { useT } from '../i18n/react.jsx';

// `message` is the translated sentence for a main process without this operation; any other
// error comes back in English from the main process and is translated when it is known.
const unavailable = (error, message, t) =>
  /Unknown operation/.test(cleanError(error)) ? message : t(cleanError(error));

export function RecordingSettings({ settings, setting, guard, call, subscribe }) {
  const t = useT();
  const [inputs, setInputs] = useState(null);
  const [languages, setLanguages] = useState(null);
  const [deviceError, setDeviceError] = useState('');
  const [languageError, setLanguageError] = useState('');
  const [download, setDownload] = useState(null);
  const [adding, setAdding] = useState(false);
  const alive = useRef(false);
  const installing = useRef(null);
  // One language, or two that Auto picks between sentence by sentence (macOS 26 only).
  const chosen = meetingLanguages(settings);
  const two = chosen.length > 1;
  const canAdd = languages?.engine !== 'legacy' && chosen.length < maxMeetingLanguages;
  const options = languageOptions(languages, t.locale);
  const installed = (code) => options.some((o) => o.locale === code && o.installed);
  // The languages this choice needs that are supported here but not downloaded yet.
  const missing = chosen.filter(
    (code) => options.some((o) => o.locale === code) && !installed(code),
  );
  const choose = (list) =>
    guard(async () => {
      for (const [key, value] of languageWrites(list)) await setting(key, value);
    });
  // A language this Mac does not list stays visible as unavailable rather than silently changing.
  const languageList = (code, without) => (
    <>
      {code && !options.some((o) => o.locale === code) && (
        <option value={code}>{t('{language} · Unavailable', { language: code })}</option>
      )}
      {options
        .filter((option) => option.locale !== without)
        .map((option) => (
          <option key={option.locale} value={option.locale}>
            {option.installed
              ? t('{language} · Installed', { language: option.name })
              : option.name}
          </option>
        ))}
    </>
  );
  useEffect(() => {
    alive.current = true;
    Promise.resolve()
      .then(() => call('audio-devices'))
      .then((r) => {
        if (alive.current) setInputs(r.inputs);
      })
      .catch((e) => {
        if (alive.current)
          setDeviceError(
            unavailable(e, t('Microphone controls are unavailable in this version.'), t),
          );
      });
    Promise.resolve()
      .then(() => call('languages'))
      .then((r) => {
        if (alive.current) setLanguages(r);
      })
      .catch((e) => {
        if (alive.current)
          setLanguageError(
            unavailable(e, t('Language controls are unavailable in this version.'), t),
          );
      });
    const unsubscribe = subscribe((event) => {
      if (event.type === 'language-progress' && installing.current === event.locale)
        setDownload({ locale: event.locale, fraction: Math.max(0, Math.min(1, event.fraction)) });
    });
    return () => {
      alive.current = false;
      unsubscribe();
    };
  }, []);
  async function install(target) {
    if (installing.current) return;
    installing.current = target;
    setLanguageError('');
    setDownload({ locale: target, fraction: 0 });
    try {
      const result = await call('install-language', target);
      if (alive.current) setLanguages(result);
    } catch (e) {
      if (alive.current)
        setLanguageError(
          unavailable(e, t('Language downloads are unavailable in this version.'), t),
        );
    } finally {
      installing.current = null;
      if (alive.current) setDownload(null);
    }
  }
  const defaultInput = inputs?.find((d) => d.isDefault);
  return (
    <>
      {inputs ? (
        <>
          <div className="setting-row">
            <div>
              <label htmlFor="inputDevice">{t('Microphone')}</label>
              <small>{t('Applies to your next recording.')}</small>
            </div>
            <select
              id="inputDevice"
              value={settings.inputDevice ?? ''}
              onChange={(e) => guard(() => setting('inputDevice', e.target.value || null))}
            >
              <option value="">
                {defaultInput
                  ? t('System default ({device})', { device: defaultInput.name })
                  : t('System default')}
              </option>
              {settings.inputDevice && !inputs.some((d) => d.uid === settings.inputDevice) && (
                <option value={settings.inputDevice}>
                  {t('Selected microphone (unavailable)')}
                </option>
              )}
              {inputs.map((device) => (
                <option key={device.uid} value={device.uid}>
                  {device.isDefault
                    ? t('{device} · Default', { device: device.name })
                    : device.name}
                </option>
              ))}
            </select>
          </div>
          <div className="setting-row">
            <div>
              <label htmlFor="echoCancellation">{t('Echo cancellation')}</label>
              <small>
                {t(
                  'Removes meeting sound from your speakers before transcription; saved recordings stay unchanged. Headphones still give the cleanest sound.',
                )}
              </small>
            </div>
            <select
              id="echoCancellation"
              className="fit"
              value={echoCancellationValue(settings.echoCancellation)}
              onChange={(e) => guard(() => setting('echoCancellation', e.target.value))}
            >
              <option value="off">{t('Off')}</option>
              <option value="auto">{t('On')}</option>
            </select>
          </div>
        </>
      ) : (
        <p className="settings-foot" role="status">
          {deviceError || t('Loading microphones…')}
        </p>
      )}
      {languages && (
        <>
          <div className="setting-row">
            <div>
              <span id="meeting-languages">
                {two ? t('Meeting languages') : t('Meeting language')}
              </span>
              <small>
                {two
                  ? t(
                      'Each sentence is transcribed in whichever language fits. Uses more processing while recording.',
                    )
                  : t('Transcribed on this Mac.')}
              </small>
            </div>
            <div className="meeting-languages" role="group" aria-labelledby="meeting-languages">
              {chosen.map((code, index) => (
                <div className="meeting-language" key={index}>
                  <select
                    aria-label={
                      two
                        ? index
                          ? t('Second language')
                          : t('First language')
                        : t('Meeting language')
                    }
                    value={code}
                    disabled={!!download}
                    // Picking the other row's language swaps the two.
                    onChange={(e) => choose(chooseLanguage(chosen, index, e.target.value))}
                  >
                    {languageList(code)}
                  </select>
                  {two && (
                    <button
                      className="icon-button small"
                      aria-label={t('Remove {language}', {
                        language: languageName(code, t.locale),
                      })}
                      disabled={!!download}
                      onClick={() => choose(removeLanguage(chosen, index))}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              ))}
              {canAdd &&
                (adding ? (
                  <div className="meeting-language">
                    <select
                      aria-label={t('Second language')}
                      value=""
                      autoFocus
                      disabled={!!download}
                      onChange={(e) => {
                        setAdding(false);
                        choose(chooseLanguage(chosen, chosen.length, e.target.value));
                      }}
                    >
                      <option value="" disabled>
                        {t('Choose a language')}
                      </option>
                      {languageList('', chosen[0])}
                    </select>
                    <button
                      className="icon-button small"
                      aria-label={t('Cancel')}
                      onClick={() => setAdding(false)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                ) : (
                  <button
                    className="text-button"
                    disabled={!!download}
                    onClick={() => setAdding(true)}
                  >
                    <Plus size={13} aria-hidden="true" />
                    {t('Add language')}
                  </button>
                ))}
            </div>
          </div>
          {languages.engine === 'legacy' ? (
            <p className="settings-foot">
              {t(
                'Languages that work on this Mac: {languages}. Apple Speech (legacy) uses macOS Dictation settings for language setup. A second meeting language needs macOS 26.',
                {
                  languages: options.map((o) => o.name).join(', ') || t('None available'),
                },
              )}
            </p>
          ) : (
            missing.map((code) => (
              <div className="language-download" key={code}>
                <button
                  className="secondary small"
                  disabled={!!download}
                  onClick={() => install(code)}
                >
                  {download?.locale === code
                    ? t('Downloading…')
                    : t('Download {language}', { language: languageName(code, t.locale) })}
                </button>
                {download?.locale === code && (
                  <>
                    <progress
                      aria-label={t('Language download progress')}
                      max={1}
                      value={download.fraction}
                    />
                    <span>{Math.round(download.fraction * 100)}%</span>
                  </>
                )}
              </div>
            ))
          )}
        </>
      )}
      {(!languages || languageError) && (
        <p className="settings-foot" role="status">
          {languageError || t('Loading meeting languages…')}
        </p>
      )}
    </>
  );
}
