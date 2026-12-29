import '@fontsource/b612-mono/latin-400.css';
import '@fontsource/b612-mono/latin-700.css';
import '@fontsource/saira-extra-condensed/latin-500.css';
import '@fontsource/saira-extra-condensed/latin-600.css';
import '@fontsource/saira-extra-condensed/latin-700.css';
import '@fontsource/saira-extra-condensed/latin-800.css';
import './ui/style.css';
import { Game } from './Game';

const boot = document.getElementById('boot')!, msg = document.getElementById('bootmsg')!;

async function start() {
  // The canvas-painted liveries use the web font, so it has to be ready first.
  await Promise.race([Promise.all(['800 40px "Saira Extra Condensed"', '700 16px "B612 Mono"'].map((f) => document.fonts.load(f))), new Promise((r) => setTimeout(r, 2500))]);
  await new Promise((r) => setTimeout(r, 30)); // let the loading screen paint
  const game = new Game(document.getElementById('view') as HTMLCanvasElement, document.getElementById('ui')!);
  (window as unknown as { game: Game }).game = game;
  if (new URLSearchParams(location.search).has('manual')) { boot.remove(); return; } // tests call game.step() themselves
  game.stage.renderer.setAnimationLoop(game.frame);
  requestAnimationFrame(() => boot.classList.add('done'));
}
start().catch((e: Error) => {
  console.error(e);
  msg.textContent = /WebGL/i.test(e.message) ? 'This game needs WebGL 2. Turn on hardware acceleration in Chrome settings, then reload.' : `Could not start: ${e.message}`;
});
