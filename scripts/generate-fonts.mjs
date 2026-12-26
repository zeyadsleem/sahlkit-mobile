#!/usr/bin/env node
// Fonts are binaries the text-snapshot push cannot carry, so a fresh clone
// (and CI) regenerates them from the official OFL source, pinned by name.
// Existing files are never overwritten; offline with fonts present = no-op.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.env.SAHLKIT_FONTS_DIR ?? join(root, 'apps/mobile/assets/fonts');
const base =
	'https://raw.githubusercontent.com/googlefonts/noto-fonts/main/hinted/ttf/NotoKufiArabic';
const weights = ['Regular', 'Medium', 'SemiBold', 'Bold'];

mkdirSync(dir, { recursive: true });
for (const weight of weights) {
	const name = `NotoKufiArabic-${weight}.ttf`;
	const dest = join(dir, name);
	if (existsSync(dest)) continue;
	const res = await fetch(`${base}/${name}`);
	if (!res.ok) throw new Error(`generate-fonts: ${name} HTTP ${res.status}`);
	const buf = Buffer.from(await res.arrayBuffer());
	if (buf.length < 50_000) throw new Error(`generate-fonts: ${name} suspiciously small`);
	writeFileSync(dest, buf);
	console.log(`generate-fonts: wrote ${name} (${buf.length} bytes)`);
}
