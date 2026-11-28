#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import * as core from './index.mjs';

const HELP = `open-energy-grid — grid mix, CO2, spot prices, smart charging, EV chargers

Usage:
  oeg grid <country> [--live]
  oeg prices <zone|country> [--live]
  oeg window <country> [--hours 3] [--mode greenest|cheapest|balanced]
  oeg chargers <lat> <lng> [--radius 25] [--min-kw 50]
  oeg sources
  oeg serve            (HTTP API, PORT env, default 8787)
  oeg mcp              (MCP stdio server)
`;

export function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const nx = argv[i + 1]; if (nx === undefined || nx.startsWith('--')) flags[k] = true; else { flags[k] = nx; i++; } }
    else pos.push(a);
  }
  return { pos, flags };
}

export async function run(argv, out = (s) => console.log(s)) {
  const { pos, flags } = parseArgs(argv);
  if (flags.mcp) return (await import('./mcp.mjs')).startStdio();
  const [cmd, a, b] = pos;
  const print = (o) => out(JSON.stringify(o, null, 2));
  switch (cmd) {
    case 'grid': return print(await core.getGridMix(a, { live: !!flags.live }));
    case 'prices': return print(await core.getSpotPrices(a, { live: !!flags.live }));
    case 'window': return print(core.optimalWindow(a, { durationHours: flags.hours ? Number(flags.hours) : 3, mode: flags.mode || 'greenest' }));
    case 'chargers': return print(core.chargersNear(a, b, { radiusKm: flags.radius ? Number(flags.radius) : 25, minKw: flags['min-kw'] ? Number(flags['min-kw']) : 50 }));
    case 'sources': return print(core.listSources());
    case 'serve': { await import('./server.mjs').then((m) => m.createApp({}).listen(Number(process.env.PORT || 8787), '127.0.0.1')); return out('serving'); }
    case 'mcp': return (await import('./mcp.mjs')).startStdio();
    default: return out(HELP);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  run(process.argv.slice(2)).catch((e) => { console.error(`error: ${e.message}`); process.exit(1); });
}
