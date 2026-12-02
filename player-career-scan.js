(function (global) {
  "use strict";

  const MAX_CALLS_PER_MINUTE = 59;
  const REQUEST_INTERVAL_MS = Math.ceil(60000 / MAX_CALLS_PER_MINUTE);
  const CACHE_VERSION = 2;
  const CACHE_PREFIX = "agentHubSeasonsInGame:v2:";

  function normalizeWallet(value) {
    const wallet = String(value || "").trim().toLowerCase();
    return /^0x[a-f0-9]{16}$/.test(wallet) ? wallet : "";
  }

  function emptyCache() {
    return { version: CACHE_VERSION, updatedAt: null, initialAges: {}, failures: [], refreshPending: [] };
  }

  function parseCache(serialized) {
    try {
      const parsed = JSON.parse(serialized || "null");
      if (!parsed || parsed.version !== CACHE_VERSION || !parsed.initialAges || typeof parsed.initialAges !== "object") return null;
      return {
        version: CACHE_VERSION,
        updatedAt: Number(parsed.updatedAt) || null,
        initialAges: Object.fromEntries(Object.entries(parsed.initialAges).flatMap(([id, value]) => {
          const age = readAge(value);
          return age === null ? [] : [[id, age]];
        })),
        failures: Array.from(new Set((Array.isArray(parsed.failures) ? parsed.failures : []).map(String).filter(Boolean))),
        refreshPending: Array.from(new Set((Array.isArray(parsed.refreshPending) ? parsed.refreshPending : []).map(String).filter(Boolean))),
      };
    } catch (error) {
      return null;
    }
  }

  async function load(wallet, database) {
    const normalized = normalizeWallet(wallet);
    if (!normalized) return emptyCache();
    const key = CACHE_PREFIX + normalized;
    let local = null;
    let stored = null;
    try { local = parseCache(localStorage.getItem(key)); } catch (error) {}
    try { stored = parseCache(await database?.read(key)); } catch (error) {}
    if (local && (!stored || local.updatedAt > stored.updatedAt)) return local;
    return stored || emptyCache();
  }

  async function save(wallet, cache, database) {
    const key = CACHE_PREFIX + wallet;
    const updatedAt = Math.max(Date.now(), (cache.updatedAt || 0) + 1);
    const serialized = JSON.stringify({ ...cache, updatedAt });
    if (database) {
      try {
        await database.write(key, serialized);
        cache.updatedAt = updatedAt;
        return true;
      } catch (error) {}
    }
    try {
      localStorage.setItem(key, serialized);
      cache.updatedAt = updatedAt;
      return true;
    } catch (error) {
      return false;
    }
  }

  function historyEvents(payload) {
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.history)) return payload.history;
    if (Array.isArray(payload?.experiences)) return payload.experiences;
    if (Array.isArray(payload?.value)) return payload.value;
    return [];
  }

  function readAge(value) {
    const age = Number(value);
    return Number.isInteger(age) && age > 0 ? age : null;
  }

  function findInitialAge(payload) {
    const initial = historyEvents(payload).find((event) => String(event?.reasonType || "").toUpperCase() === "INITIAL");
    return readAge(initial?.values?.age);
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function countCached(players, cache) {
    return players.reduce((count, player) => count + (Object.prototype.hasOwnProperty.call(cache.initialAges, String(player.id)) ? 1 : 0), 0);
  }

  function countFailed(players, cache) {
    const playerIds = new Set(players.map((player) => String(player.id)));
    return (Array.isArray(cache.failures) ? cache.failures : []).reduce((count, id) => count + (playerIds.has(String(id)) ? 1 : 0), 0);
  }

  function remainingPlayers(players, cache) {
    const refreshPending = new Set(cache.refreshPending);
    return players.filter((player) => {
      const id = String(player.id);
      return refreshPending.has(id) || !Object.prototype.hasOwnProperty.call(cache.initialAges, id);
    });
  }

  function countRemaining(players, cache) {
    return remainingPlayers(players, cache).length;
  }

  async function scan(options) {
    const wallet = normalizeWallet(options.wallet);
    if (!wallet) throw new Error("A valid wallet address is required for the season scan.");
    const apiBase = String(options.apiBase || "").replace(/\/$/, "");
    if (!apiBase) throw new Error("The player API address is unavailable.");

    const locks = global.navigator?.locks;
    if (!locks) return scanWallet(options, wallet, apiBase);
    let entered = false;
    try {
      return await locks.request(CACHE_PREFIX + wallet, { ifAvailable: true }, (lock) => {
        entered = true;
        if (!lock) throw new Error("A season scan is already running for this wallet in another tab.");
        return scanWallet(options, wallet, apiBase);
      });
    } catch (error) {
      if (entered || error.name !== "SecurityError") throw error;
      return scanWallet(options, wallet, apiBase);
    }
  }

  async function scanWallet(options, wallet, apiBase) {
    const uniquePlayers = Array.from(new Map((options.players || []).filter((player) => player?.id).map((player) => [String(player.id), player])).values());
    const stored = await load(wallet, options.database);
    const cache = options.cache || stored;
    if (stored.updatedAt > cache.updatedAt) {
      const initialAges = { ...cache.initialAges, ...stored.initialAges };
      Object.assign(cache, stored, { initialAges });
    }
    const failedIds = new Set(cache.failures || []);
    const queue = options.retryFailed
      ? uniquePlayers.filter((player) => failedIds.has(String(player.id)))
      : options.force
        ? uniquePlayers
        : remainingPlayers(uniquePlayers, cache);
    let saved = true;
    if (options.force && !options.retryFailed) {
      cache.refreshPending = queue.map((player) => String(player.id));
      saved = await save(wallet, cache, options.database);
    }
    const refreshPending = new Set(cache.refreshPending);
    const total = queue.length;
    const startedAt = Date.now();
    let completed = 0;
    let failures = 0;
    let lastStartedAt = 0;
    let rateLimited = false;
    let cancelled = false;

    const report = () => {
      const elapsed = Date.now() - startedAt;
      const cadence = completed ? Math.max(REQUEST_INTERVAL_MS, elapsed / completed) : REQUEST_INTERVAL_MS;
      options.onProgress?.({
        completed,
        total,
        failures,
        failedCount: countFailed(uniquePlayers, cache),
        cached: countCached(uniquePlayers, cache),
        playerCount: uniquePlayers.length,
        etaMs: Math.ceil((total - completed) * cadence),
        rateLimited,
        cancelled,
        saved,
        cache,
      });
    };

    report();
    for (const player of queue) {
      if (options.shouldStop?.()) {
        cancelled = true;
        break;
      }
      const waitMs = Math.max(0, REQUEST_INTERVAL_MS - (Date.now() - lastStartedAt));
      if (waitMs) await delay(waitMs);
      if (options.shouldStop?.()) {
        cancelled = true;
        break;
      }

      lastStartedAt = Date.now();
      let initialAge = null;
      try {
        const response = await fetch(`${apiBase}/players/${encodeURIComponent(player.id)}/experiences/history`, {
          headers: { Accept: "application/json" },
        });
        rateLimited = response.status === 429;
        if (!response.ok) throw new Error(`Player history API failed with ${response.status}.`);
        initialAge = findInitialAge(await response.json());
        if (initialAge === null) throw new Error("Player history did not include a usable INITIAL age.");
        cache.initialAges[String(player.id)] = initialAge;
        failedIds.delete(String(player.id));
      } catch (error) {
        failures += 1;
        failedIds.add(String(player.id));
      }
      cache.failures = Array.from(failedIds);
      if (!rateLimited && refreshPending.delete(String(player.id))) cache.refreshPending = Array.from(refreshPending);
      completed += 1;
      saved = await save(wallet, cache, options.database);
      report();
      if (rateLimited) break;
    }

    return { cache, completed, total, failures, rateLimited, cancelled, saved };
  }

  global.AgentHubCareerScan = Object.freeze({
    MAX_CALLS_PER_MINUTE,
    REQUEST_INTERVAL_MS,
    load,
    countCached,
    countFailed,
    countRemaining,
    scan,
  });
})(window);
