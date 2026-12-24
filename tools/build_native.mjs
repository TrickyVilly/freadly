// Сборка нативного моста Capacitor в один самодостаточный файл www/js/native-bridge.js.
// Запуск: npm run build:native (нужен Node.js 24+).
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

if (!process.env.STRANICA_SKIP_WWW_CHECK) {
  // Проверяем, что каталог www уже подготовлен (tools/sync_www.py).
  const fs = await import('node:fs');
  if (!fs.existsSync(path.join(root, 'www', 'index.html'))) {
    console.error('Сначала подготовьте каталог www: python tools/sync_www.py');
    process.exit(1);
  }
}

await build({
  entryPoints: [path.join(root, 'native', 'bridge.js')],
  outfile: path.join(root, 'www', 'js', 'native-bridge.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome100'],
  minify: true,
  legalComments: 'none',
  logLevel: 'info',
});
