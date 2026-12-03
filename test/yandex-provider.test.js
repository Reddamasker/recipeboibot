import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'dishfinder-yandex-'));
Object.assign(process.env, {
  DATABASE_PATH: path.join(dir,'data.sqlite'), AI_PROVIDER:'yandex', YANDEX_FOLDER_ID:'test-folder',
  YANDEX_API_KEY:'test-yandex', OPENAI_API_KEY:'unused-old-key', OPENAI_HTTPS_PROXY:'http://unused.invalid',
  TELEGRAM_POLLING:'false'
});
const { config } = await import('../src/config.js');
const { yandexChatBody } = await import('../src/yandex-ai.js');
const { normalizeRecipe, transcribeAudio, transcribeMedia } = await import('../src/openai.js');
const { generateRecipeImage } = await import('../src/recipe-images.js');
const { db } = await import('../src/db.js');
after(() => { db.close(); rmSync(dir,{recursive:true, force:true}); });

test('Yandex handles structured recipes, illustrations and voice without contacting the legacy provider', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(url);
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.authorization, 'Api-Key test-yandex');
    const req = init.body && JSON.parse(init.body);
    switch (url) {
      case 'https://ai.api.cloud.yandex.net/v1/chat/completions':
        assert.equal(req.model, 'gpt://test-folder/aliceai-llm');
        assert.equal(req.response_format.json_schema.name, 'recipe_extraction');
        return Response.json({ choices:[{finish_reason:'stop', message:{content:JSON.stringify({title:'Суп',ingredients:[{name:'вода'}],steps:[{text:'Вскипятить воду'}]})}}], usage:{prompt_tokens:50,completion_tokens:10,total_tokens:60} });
      case 'https://ai.api.cloud.yandex.net/v1/images/generations':
        assert.equal(req.model,'art://test-folder/aliceai-image-art-3.0');
        assert.ok([...req.prompt].length <= 500);
        return Response.json({data:[{b64_json:Buffer.from('89504e470d0a1a0a','hex').toString('base64')}]});
      case 'https://stt.api.cloud.yandex.net/stt/v3/recognizeFileAsync':
        assert.equal(req.recognitionModel.audioFormat.containerAudio.containerAudioType,'OGG_OPUS');
        return Response.json({id:'job-1',done:false});
      case 'https://operation.api.cloud.yandex.net/operations/job-1':
        return Response.json({id:'job-1',done:true});
      case 'https://stt.api.cloud.yandex.net/stt/v3/getRecognition?operation_id=job-1':
        return new Response([
          {result:{audioCursors:{finalIndex:'0'},final:{alternatives:[{text:'два яйца'}]}}},
          {result:{finalRefinement:{finalIndex:'0',normalizedText:{alternatives:[{text:'2 яйца'}]}}}},
          {result:{audioCursors:{finalIndex:'1'},final:{alternatives:[{text:'и соль'}]}}}
        ].map(x=>JSON.stringify(x)).join('\n'));
      default: throw new Error('Unexpected request to ' + url);
    }
  });
  const result = await normalizeRecipe({userId:null,text:'Вскипятить воду',sourceName:'Тест'});
  assert.equal(result.title,'Суп');
  assert.equal(db.prepare("SELECT total_units FROM provider_requests WHERE operation='recipe_extraction'").get().total_units,60);
  assert.equal((await generateRecipeImage(null,{title:'Суп'})).mime,'image/png');
  assert.equal(await transcribeAudio({userId:null,buffer:Buffer.from('OggS fixture OpusHead')}),'2 яйца и соль');
  assert.equal(calls.length,5);
});

test('photo pages and video frames use the Yandex-hosted vision model', () => {
  const body = yandexChatBody({model:config.textModel, instructions:'Прочитай рецепт',max_output_tokens:500,
    input:[{role:'user',content:[{type:'input_text',text:'Фото'},{type:'input_image',image_url:'data:image/jpeg;base64,abc'}]}],
    text:{format:{name:'extraction',strict:true,schema:{type:'object'}}}});
  assert.equal(body.model,'gpt://test-folder/qwen3.6-35b-a3b');
  assert.deepEqual(body.messages[1].content[1],{type:'image_url',image_url:{url:'data:image/jpeg;base64,abc'}});
});

test('a photo recipe missing a transcribed ingredient is retried and rejected', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    const data = body.model === config.visionModel
      ? { transcript: 'рис — 100 г\nморковь — 1 шт.\nвода — 250 мл\nВарите 20 минут.' }
      : { title: 'Рис', ingredients: [{ name: 'рис', confidence: 1 }], steps: [{ text: 'Варите 20 минут', confidence: 1 }], coverageComplete: true, missingParts: [] };
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(data) } }] });
  });
  await assert.rejects(normalizeRecipe({ image: { mime: 'image/png', buffer: Buffer.from('fixture') } }),
    { code: 'RECIPE_EXTRACTION_INCOMPLETE' });
  assert.deepEqual(requests.map(request => request.model), [config.visionModel, config.textModel, config.textModel]);
  assert.ok(requests[1].messages[1].content.some(part => part.text?.includes('морковь')));
});

test('SpeechKit receives the audio in an MP4 with its index at the end', async t => {
  if (spawnSync(config.ffmpegPath, ['-version']).error?.code === 'ENOENT') return t.skip('FFmpeg is checked in the release container');
  const file = path.join(dir,'indexed-at-end.mp4');
  const generate = spawnSync(config.ffmpegPath, ['-loglevel','error','-f','lavfi','-i','testsrc2=size=320x240:rate=15',
    '-f','lavfi','-i','sine=frequency=440','-t','2','-c:v','mpeg4','-q:v','3','-c:a','aac',file], { encoding:'utf8' });
  assert.equal(generate.status,0,generate.stderr);
  const bytes = readFileSync(file);
  assert.ok(bytes.indexOf('moov') > 65536 && bytes.indexOf('moov') > bytes.indexOf('mdat'));
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('recognizeFileAsync')) {
      const audio = Buffer.from(JSON.parse(init.body).content,'base64');
      assert.equal(audio.toString('ascii',0,4),'OggS');
      assert.ok(audio.length > 2000);
      return Response.json({ id:'fixture', done:true });
    }
    assert.ok(url.endsWith('getRecognition?operation_id=fixture'));
    return Response.json({ result: { final: { alternatives: [{ text:'готово' }] } } });
  });
  assert.equal(await transcribeMedia({userId:null,buffer:bytes,mime:'video/mp4'}),'готово');
});

const pilotFlashModel = 'gpt://test-folder/aliceai-llm-flash';
const pilotText = 'Рис с морковью\nИнгредиенты:\nрис — 100 г\nморковь — 1 шт.\nПриготовление:\n1. Промойте рис.\n2. Нарежьте морковь и варите с рисом 20 минут.';
const pilotCard = { title: 'Рис с морковью', ingredients: [
  { name: 'рис', quantity: 100, unit: 'г', confidence: 1 }, { name: 'морковь', quantity: 1, unit: 'шт', confidence: 1 }
], steps: [{ position: 1, text: 'Промойте рис.', confidence: 1 },
  { position: 2, text: 'Нарежьте морковь и варите с рисом 20 минут.', confidence: 1 }],
nutrition: { calories: 180, protein: 4, fat: 1, carbs: 37, basis: 'serving', servings: 2 } };

function pilotRequests(t, answer) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const data = answer(body.model);
    if (data instanceof Response) return data;
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(data) } }],
      usage: { prompt_tokens: 60, completion_tokens: 25, total_tokens: 85 } });
  });
  return calls;
}

test('verified Flash text is used once, incomplete text bypasses the pilot', async t => {
  const calls = pilotRequests(t, () => pilotCard);
  const recipe = await normalizeRecipe({ text: pilotText }, { useFlash: true });
  assert.equal(recipe.ingredients[0].quantity, 100);
  await normalizeRecipe({ text: pilotText.replace('морковь — 1 шт.', 'морковь по вкусу') }, { useFlash: true });
  await normalizeRecipe({ text: pilotText }, { useFlash: false });
  assert.deepEqual(calls.map(c => c.model), [pilotFlashModel, config.textModel, config.textModel]);
});

for (const [label, change] of [
  ['wrong amount', r => { r.ingredients[0].quantity = 10; }],
  ['missing ingredient', r => r.ingredients.pop()],
  ['invented ingredient', r => r.ingredients.push(r.ingredients[0])],
  ['missing or altered units', r => { r.ingredients[1].unit = 'кг'; }],
  ['wrong cooking time', r => { r.steps[1].text = r.steps[1].text.replace('20', '2'); }],
  ['missing step', r => r.steps.pop()]
]) {
  test('Flash fallback on ' + label, async t => {
    const calls = pilotRequests(t, model => {
      const card = structuredClone(pilotCard);
      if (model === pilotFlashModel) change(card);
      return card;
    });
    const result = await normalizeRecipe({ text: pilotText }, { useFlash: true });
    assert.deepEqual(result.ingredients, pilotCard.ingredients);
    assert.deepEqual(calls.map(c => c.model), [pilotFlashModel, config.textModel]);
  });
}

test('photos keep the Qwen transcript as input and do not echo it in either Alice response', async t => {
  const calls = pilotRequests(t, model => model === config.visionModel ? { transcript: pilotText }
    : { ...pilotCard, coverageComplete: model === config.textModel, missingParts: [] });
  const result = await normalizeRecipe({ image: { mime: 'image/png', buffer: Buffer.from('fixture') } }, { useFlash: true });
  assert.equal(result.coverageComplete, undefined);
  assert.deepEqual(calls.map(c => c.model), [config.visionModel, pilotFlashModel, config.textModel]);
  for (const body of calls.slice(1)) {
    const schema = body.response_format.json_schema.schema;
    assert.ok(schema.required.includes('coverageComplete'));
    assert.equal('sourceText' in schema.properties, false);
    assert.ok(!body.messages[0].content.includes('заполни sourceText'));
    assert.ok(body.messages[1].content.some(p => p.text?.includes('морковь')));
  }
});

test('retry a truncated Flash result on Alice, propagate a provider refusal', async t => {
  let refusal = false;
  const calls = pilotRequests(t, model => model === config.textModel ? pilotCard :
    Response.json({ choices: [{ finish_reason: refusal ? 'content_filter' : 'length', message: {} }] }));
  await normalizeRecipe({ text: pilotText }, { useFlash: true });
  refusal = true;
  await assert.rejects(normalizeRecipe({ text: pilotText }, { useFlash: true }), { errorCode: 'provider_refusal' });
  assert.deepEqual(calls.map(c => c.model), [pilotFlashModel, config.textModel, pilotFlashModel]);
});
