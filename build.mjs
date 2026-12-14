// Scans /videos, converts .mkv -> .mp4 (browsers can't play MKV reliably),
// makes thumbnails, writes videos.json. Needs ffmpeg + ffprobe.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const DIR = 'videos', THUMBS = 'thumbs';
const KEEP_MKV = process.env.KEEP_MKV === '1';
const run = (c, a) => spawnSync(c, a, { encoding: 'utf8', maxBuffer: 1 << 26 });
const walk = d => fs.readdirSync(d, { withFileTypes: true })
  .flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);

fs.mkdirSync(DIR, { recursive: true });
fs.mkdirSync(THUMBS, { recursive: true });

function probe(f) {
  const r = run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name:format=duration', '-of', 'json', f]);
  try { return JSON.parse(r.stdout); } catch { return {}; }
}

function toMp4(f, out) {
  const p = probe(f), s = p.streams || [];
  const v = s.find(x => x.codec_type === 'video')?.codec_name;
  const a = s.find(x => x.codec_type === 'audio')?.codec_name;
  const vc = v === 'h264' ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-crf', '23', '-preset', 'veryfast', '-pix_fmt', 'yuv420p'];
  const ac = !a ? [] : ['aac', 'mp3'].includes(a) ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '160k'];
  const r = run('ffmpeg', ['-y', '-i', f, '-map', '0:v:0', '-map', '0:a:0?', ...vc, ...ac, '-movflags', '+faststart', out]);
  return r.status === 0;
}

// 1. MKV -> MP4
for (const f of walk(DIR).filter(f => /\.mkv$/i.test(f))) {
  const out = f.replace(/\.mkv$/i, '.mp4');
  if (!fs.existsSync(out)) {
    console.log('converting', f);
    if (!toMp4(f, out)) { console.error('FAILED', f); fs.rmSync(out, { force: true }); continue; }
  }
  if (!KEEP_MKV) fs.rmSync(f);
}

// 2. Index + thumbnails
const gitDate = f => {
  const r = run('git', ['log', '-1', '--format=%cI', '--', f]);
  return r.stdout.trim() || fs.statSync(f).mtime.toISOString();
};
const files = walk(DIR).filter(f => /\.(mp4|webm|m4v|mov|ogv|mkv)$/i.test(f));
const keep = new Set();
const list = files.map(f => {
  const id = f.replace(/\.[^.]+$/, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
  const thumb = `${THUMBS}/${id}.jpg`;
  keep.add(path.basename(thumb));
  if (!fs.existsSync(thumb)) {
    for (const t of ['3', '0'])
      if (run('ffmpeg', ['-y', '-ss', t, '-i', f, '-frames:v', '1', '-vf', 'scale=480:-2', thumb]).status === 0 && fs.existsSync(thumb)) break;
  }
  const dur = parseFloat(probe(f).format?.duration) || 0;
  return {
    id,
    title: path.basename(f).replace(/\.[^.]+$/, '').replace(/[_]+/g, ' '),
    src: f.split(path.sep).join('/'),
    thumb: fs.existsSync(thumb) ? thumb : '',
    duration: dur,
    size: fs.statSync(f).size,
    added: gitDate(f),
  };
}).sort((a, b) => b.added.localeCompare(a.added));

for (const t of fs.readdirSync(THUMBS)) if (!keep.has(t)) fs.rmSync(path.join(THUMBS, t));
fs.writeFileSync('videos.json', JSON.stringify(list, null, 1));
console.log(`${list.length} videos indexed`);
