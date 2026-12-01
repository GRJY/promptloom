'use strict';
// Tüm kaynak dosyalarının sözdizimini denetler (bağımlılık gerektirmez).
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const files = ['src', 'test', 'scripts', 'extension'].flatMap((d) => walk(path.join(__dirname, '..', d))).filter((f) => f.endsWith('.js'));
for (const f of files) execFileSync(process.execPath, ['--check', f], { stdio: 'inherit' });
console.log(`ok: ${files.length} dosya`);
