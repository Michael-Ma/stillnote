import assert from 'node:assert/strict';

export const meetingLanguagesScenario = { connected: false };

const auto =
  'Each sentence is transcribed in whichever language fits. Uses more processing while recording.';

async function recordingSettings(page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Recording', exact: true }).click();
  return page.getByRole('group', { name: /^Meeting languages?$/ });
}

// Records briefly and returns what the main process planned and what the note saved.
async function record(h, title) {
  const page = h.page;
  const note = await h.create(title);
  await page.getByRole('button', { name: 'Start recording', exact: true }).click();
  const live = (await h.waitForState((s) => !!s.recording && !s.starting)).recording;
  await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
  const state = await h.waitForState(
    (s, id) =>
      !s.recording && !!s.meetings.find((m) => m.id === id)?.recordings?.[0]?.tracks?.length,
    note.id,
  );
  const saved = state.meetings.find((m) => m.id === note.id).recordings[0];
  await page.getByRole('button', { name: 'Back to Home', exact: true }).click();
  return { live: live.locales, saved: saved.locale };
}

export async function meetingLanguages(h) {
  const page = await h.launch();
  await h.call('setting', 'autoEnhance', false);

  // A new notebook starts with one language, the Mac's (en-US here), and offers a second.
  assert.equal((await h.state()).settings.locale, 'en-US');
  let group = await recordingSettings(page);
  const row = page.locator('.setting-row', { has: group });
  await row.getByText('Transcribed on this Mac.', { exact: true }).waitFor();
  assert.equal(await group.getByRole('combobox').count(), 1);
  assert.equal(await group.getByLabel('Meeting language', { exact: true }).inputValue(), 'en-US');
  assert.equal(await group.getByRole('button', { name: /^Remove / }).count(), 0);
  await h.screenshot('one-language');

  // Add language: nothing changes until a language is picked, and Cancel leaves it as it was.
  const add = group.getByRole('button', { name: 'Add language', exact: true });
  await add.click();
  const second = group.getByLabel('Second language', { exact: true });
  assert.equal(await second.inputValue(), '');
  const offered = await second.locator('option').evaluateAll((list) => list.map((o) => o.value));
  assert.ok(!offered.includes('en-US'), 'the first language is not offered again');
  assert.equal((await h.state()).settings.locale, 'en-US');
  await group.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await group.getByRole('combobox').count(), 1);

  // Picking a second language turns on Auto with that pair.
  await add.click();
  await second.selectOption('zh-CN');
  await h.waitForState(
    (s) => s.settings.locale === 'auto' && s.settings.autoLocales?.join() === 'en-US,zh-CN',
  );
  group = page.getByRole('group', { name: 'Meeting languages', exact: true });
  await row.getByText(auto, { exact: true }).waitFor();
  assert.equal(await group.getByRole('button', { name: 'Add language' }).count(), 0, 'two at most');
  assert.equal(await group.getByRole('button', { name: /^Remove / }).count(), 2);
  await h.screenshot('two-languages');

  // Picking the other row's language swaps the two.
  await group.getByLabel('First language', { exact: true }).selectOption('zh-CN');
  await h.waitForState((s) => s.settings.autoLocales?.join() === 'zh-CN,en-US');
  await page.keyboard.press('Escape');
  assert.deepEqual(await record(h, 'E2E two languages'), {
    live: ['zh-CN', 'en-US'],
    saved: 'auto',
  });

  // Removing English leaves Chinese alone, a fixed language again.
  group = await recordingSettings(page);
  await group.getByRole('button', { name: 'Remove English (United States)', exact: true }).click();
  await h.waitForState((s) => s.settings.locale === 'zh-CN');
  await page.getByText('Transcribed on this Mac.', { exact: true }).waitFor();
  assert.equal(await group.getByLabel('Meeting language', { exact: true }).inputValue(), 'zh-CN');
  await page.keyboard.press('Escape');
  assert.deepEqual(await record(h, 'E2E one language'), { live: ['zh-CN'], saved: 'zh-CN' });

  // The same picker in Chinese, with one language and then two.
  await recordingSettings(page);
  await page.getByRole('button', { name: 'General', exact: true }).click();
  await page.getByLabel('App language', { exact: true }).selectOption('zh-Hans');
  await page.getByRole('button', { name: '录音', exact: true }).click();
  await page.getByText('在这台 Mac 上转写。', { exact: true }).waitFor();
  await h.screenshot('one-language-zh');
  await page.getByRole('button', { name: '添加语言', exact: true }).click();
  await page.getByLabel('第二种语言', { exact: true }).selectOption('en-US');
  await h.waitForState((s) => s.settings.autoLocales?.join() === 'zh-CN,en-US');
  await page.getByRole('button', { name: /^移除/ }).first().waitFor();
  await h.screenshot('two-languages-zh');
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await page.getByLabel('应用语言', { exact: true }).selectOption('en');
  await page.getByRole('heading', { name: 'General', exact: true }).waitFor();
  h.assertNoRendererErrors();
}
