// Explicit diagnostic for public test links. Fixtures stay outside the running bot.
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
const [mode, first, second] = process.argv.slice(2);
if (!((mode === '--record' && first && second) || (mode === '--replay' && first && !second))) {
  throw new Error('Use --record PUBLIC_VIDEO_URL NEW_FILE or --replay FILE');
}
if (mode === '--record' && existsSync(second)) throw new Error('Fixture already exists. Use --replay.');
const dir = mkdtempSync(path.join(tmpdir(), 'dishfinder-video-replay-'));
process.env.DATABASE_PATH = path.join(dir, 'replay.sqlite');
process.env.AI_PROVIDER = 'yandex';
try {
  const { normalizeRecipe } = await import('../src/openai.js');
  const { validateVideoRecipe } = await import('../src/video-recipe-validation.js');
  let recipe;
  if (mode === '--record') {
    const { extractYoutubeRecipe } = await import('../src/youtube-recipe.js');
    const { youtubeVideo } = await import('../src/youtube.js');
    const { pinterestPin, extractPinterestRecipe } = await import('../src/pinterest.js');
    const extract = youtubeVideo(first) ? extractYoutubeRecipe : pinterestPin(first) ? extractPinterestRecipe : null;
    if (!extract) throw new Error('Use a public YouTube or Pinterest link.');
    let lastInput;
    const run = await extract(first, { normalize: async input => {
      const result = await normalizeRecipe(input);
      lastInput = input;
      return result;
    } });
    recipe = run.recipe;
    validateVideoRecipe(recipe);
    const { text, image, images, compactVideo, sourceName } = lastInput;
    const pack = f => ({ seconds: f.seconds, mime: f.mime, base64: f.buffer.toString('base64') });
    writeFileSync(second, JSON.stringify({ version: 1, text, image: image && pack(image),
      images: images?.map(pack), compactVideo, sourceName }), { flag: 'wx', mode: 0o600 });
  } else {
    const fixture = JSON.parse(readFileSync(first, 'utf8'));
    if (fixture.version !== 1 || typeof fixture.text !== 'string') throw new Error('Unsupported fixture.');
    const unpack = f => ({ seconds: f.seconds, mime: f.mime, buffer: Buffer.from(f.base64, 'base64') });
    recipe = await normalizeRecipe({ text: fixture.text, sourceName: fixture.sourceName,
      compactVideo: fixture.compactVideo, image: fixture.image && unpack(fixture.image), images: fixture.images?.map(unpack) });
    validateVideoRecipe(recipe);
  }
  console.log(JSON.stringify({ title: recipe.title, ingredients: recipe.ingredients, steps: recipe.steps }));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
