#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as core from './index.mjs';

const HELP = `open-energy-grid — grid mix, CO2, spot prices, smart charging, EV chargers

Usage:
  oeg grid <country|zone> [--live] [--hour 0..23]
  oeg prices <zone|country> [--live]
  oeg window <country|zone> [--hours 3 | --duration 3] [--mode greenest|cheapest|balanced]
  oeg optimal-window <country|zone> [--hours 3 | --duration 3] [--mode greenest|cheapest|balanced]
  oeg chargers (<lat>,<lng> | <lat> <lng>) [--radius 25] [--min-kw 50]
  oeg countries
  oeg sources
  oeg serve [--port 8787] [--host 127.0.0.1]   (TRUST_PROXY=<n> behind reverse proxies)
  oeg mcp              (or --mcp: MCP stdio server)

Output is always JSON. Seed hours are UTC; the seed is an illustrative typical day, not a measurement.
`;

const BOOL_FLAGS = new Set(['live', 'json', 'help', 'version', 'mcp']);

export function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { flags.help = true; continue; }
    if (a === '-v') { flags.version = true; continue; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const k = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      const v = eq >= 0 ? a.slice(eq + 1) : undefined;
      if (BOOL_FLAGS.has(k)) {
        flags[k] = v === undefined ? true : (v !== 'false' && v !== '0');
      } else if (v !== undefined) {
        flags[k] = v;
      } else {
        const nx = argv[i + 1];
        if (nx === undefined || nx.startsWith('--')) throw new core.EnergyGridError(`option --${k} requires a value`);
        flags[k] = nx; i++;
      }
    } else {
      pos.push(a);
    }
  }
  return { pos, flags };
}

function parseCoords(posRest, flags) {
  if (flags.lat !== undefined || flags.lng !== undefined) {
    return [flags.lat, flags.lng];
  }
  if (posRest.length >= 1 && String(posRest[0]).includes(',')) {
    const parts = String(posRest[0]).split(',').map((s) => s.trim());
    if (parts.length !== 2 || !parts[0] || !parts[1]) throw new core.EnergyGridError('coordinates must be <lat>,<lng>');
    return [parts[0], parts[1]];
  }
  return [posRest[0], posRest[1]];
}

export async function run(argv, out = (s) => console.log(s)) {
  const { pos, flags } = parseArgs(argv);
  if (flags.mcp) return (await import('./mcp.mjs')).startStdio();
  if (flags.version) return out(core.VERSION);
  const [cmd, a] = pos;
  if (!cmd || flags.help || cmd === 'help') return out(HELP);
  const print = (o) => out(JSON.stringify(o, null, 2));
  switch (cmd) {
    case 'grid': return print(await core.getGridMix(a, { live: !!flags.live, hour: flags.hour !== undefined ? Number(flags.hour) : undefined }));
    case 'prices': return print(await core.getSpotPrices(a, { live: !!flags.live }));
    case 'window':
    case 'optimal-window': {
      const rawHours = flags.hours ?? flags.duration ?? flags['duration-hours'];
      const durationHours = rawHours !== undefined ? Number(rawHours) : 3;
      return print(core.optimalWindow(a, { durationHours, mode: flags.mode || 'greenest' }));
    }
    case 'chargers': {
      const [lat, lng] = parseCoords(pos.slice(1), flags);
      return print(core.chargersNear(lat, lng, { radiusKm: flags.radius !== undefined ? Number(flags.radius) : 25, minKw: flags['min-kw'] !== undefined ? Number(flags['min-kw']) : 50 }));
    }
    case 'countries': return print(core.listCountries());
    case 'sources': return print(core.listSources());
    case 'serve': {
      const port = flags.port !== undefined ? Number(flags.port) : Number(process.env.PORT || 8787);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new core.EnergyGridError('invalid --port');
      const host = typeof flags.host === 'string' ? flags.host : (process.env.HOST || '127.0.0.1');
      const { createApp } = await import('./server.mjs');
      const srv = createApp({ trustProxy: Number(process.env.TRUST_PROXY) || 0 });
      await new Promise((resolve) => srv.listen(port, host, resolve));
      return out(`open-energy-grid listening on http://${host}:${srv.address().port}`);
    }
    case 'mcp': return (await import('./mcp.mjs')).startStdio();
    default: throw new core.EnergyGridError(`unknown command '${cmd}'. Run with --help for usage.`, 'unknown_command', 400);
  }
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})();

if (isMain) {
  run(process.argv.slice(2)).catch((e) => {
    console.error(`error: ${e.message}`);
    process.exit(e instanceof core.EnergyGridError ? 2 : 1);
  });
}
