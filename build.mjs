/* esbuild 打包：src/main.js → 内联进 dist/index.html（单文件，无外部资源依赖） */
import * as esbuild from 'esbuild';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.dirname(fileURLToPath(import.meta.url));

const result = await esbuild.build({
  entryPoints: [path.join(root, 'src/main.js')],
  bundle: true,
  minify: process.env.MINIFY !== '0',
  write: false,
  format: 'iife',
  target: ['es2018'],
  define: { 'process.env.NODE_ENV': '"production"' },
  // three.js 全量较大，去除不必要部分由 tree-shaking 自动处理
  legalComments: 'none',
});

const template = fs.readFileSync(path.join(root, 'index.template.html'), 'utf8');
const js = result.outputFiles[0].text;
// 转义 </script> 防止内联破坏
const safeJs = js.replace(/<\/script>/gi, '<\\/script>');
const html = template.replace('/*__BUNDLE__*/', () => safeJs);

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist/index.html'), html);
console.log('build ok, size =', (html.length / 1024).toFixed(0), 'KB');
