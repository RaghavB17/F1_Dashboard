const DRIVER_IDS = {
  ANT: 'antonelli', RUS: 'russell', LEC: 'leclerc', HAM: 'hamilton',
  NOR: 'norris', PIA: 'piastri', VER: 'verstappen', HAD: 'hadjar',
  LAW: 'lawson', LIN: 'lindblad', GAS: 'gasly', COL: 'colapinto',
  ALB: 'albon', SAI: 'sainz', BEA: 'bearman', OCO: 'ocon', HUL: 'hulkenberg',
  BOR: 'bortoleto', STR: 'stroll', ALO: 'alonso', BOT: 'bottas', PER: 'perez'
};
const driverCache = new Map();
const UPSTREAM_TIMEOUT_MS = 8000;

export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=86400, stale-if-error=86400');
    
    const code = (req.query.code || '').toUpperCase();
    if (!code) {
      return res.status(200).json({ career: { wins: 0, poles: 0 }, season_results: [], championships: [] });
    }
  
    // Hardcoded active World Champions for lightning-fast lookups. 
    // This completely bypasses the Jolpica "season_year" API limitation.
    const WORLD_CHAMPIONS = {
      'HAM': ['2008', '2014', '2015', '2017', '2018', '2019', '2020'],
      'VER': ['2021', '2022', '2023', '2024'], 
      'ALO': ['2005', '2006'],
      'NOR': ['2025']
    };
  
    try {
      const fetchJson = async (url) => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
          try {
            const response = await fetch(url, { signal: controller.signal });
            if (response.ok) return await response.json();
          } catch {
            // Retry once before treating the provider as unavailable.
          } finally {
            clearTimeout(timeout);
          }
        }
        return null;
      };
  
      // Known current drivers do not need a second, fragile standings request
      // merely to resolve an ID. Unknown codes still get the provider lookup.
      let driverId = DRIVER_IDS[code] || null;
      if (!driverId) {
          const drvData = await fetchJson('https://api.jolpi.ca/ergast/f1/current/driverStandings.json');
          const driverList = drvData?.MRData?.StandingsTable?.StandingsLists?.[0]?.DriverStandings || [];
          const driverMatch = driverList.find(d => d.Driver?.code === code);
          if (driverMatch) {
            driverId = driverMatch.Driver.driverId;
          } else {
            const allDrvData = await fetchJson('https://api.jolpi.ca/ergast/f1/drivers.json?limit=1000');
            const allDrivers = allDrvData?.MRData?.DriverTable?.Drivers || [];
            const fallbackMatch = allDrivers.find(d => d.code === code);
            if (fallbackMatch) driverId = fallbackMatch.driverId;
          }
      }
      
      if (!driverId) {
          const cached = driverCache.get(code);
          if (cached) return res.status(200).json({ ...cached, _stale: true });
          return res.status(503).json({ error: 'Driver data temporarily unavailable' });
      }
  
      // 2. Fetch career stats and recent form concurrently
      const [winsData, polesData, resultsData] = await Promise.all([
        fetchJson(`https://api.jolpi.ca/ergast/f1/drivers/${driverId}/results/1.json?limit=1`),
        fetchJson(`https://api.jolpi.ca/ergast/f1/drivers/${driverId}/qualifying/1.json?limit=1`),
        fetchJson(`https://api.jolpi.ca/ergast/f1/current/drivers/${driverId}/results.json`)
      ]);
  
      const career = {
        wins: parseInt(winsData?.MRData?.total, 10),
        poles: parseInt(polesData?.MRData?.total, 10)
      };

      // A failed lookup must not be presented as "0 career wins/poles".
      if (!Number.isFinite(career.wins) || !Number.isFinite(career.poles)) {
        const cached = driverCache.get(code);
        if (cached) return res.status(200).json({ ...cached, _stale: true });
        return res.status(503).json({ error: 'Driver statistics temporarily unavailable' });
      }
  
      // 3. Process recent form
      const races = resultsData?.MRData?.RaceTable?.Races || [];
      let season_results = races.map(r => {
        const resObj = r.Results?.[0] || {};
        return {
          pos: parseInt(resObj.position || 0),
          status: resObj.status || '',
          short_name: (r.raceName || '').replace(' Grand Prix', ''),
          points: parseFloat(resObj.points || 0)
        };
      }).reverse().slice(0, 5); 
  
      // Fallback: If current season has no races yet, fetch last year's results
      if (season_results.length === 0) {
         const previousSeason = new Date().getUTCFullYear() - 1;
         const lastYearData = await fetchJson(`https://api.jolpi.ca/ergast/f1/${previousSeason}/drivers/${driverId}/results.json`);
         const lastYearRaces = lastYearData?.MRData?.RaceTable?.Races || [];
         season_results = lastYearRaces.map(r => {
           const resObj = r.Results?.[0] || {};
           return {
             pos: parseInt(resObj.position || 0),
             status: resObj.status || '',
             short_name: (r.raceName || '').replace(' Grand Prix', ''),
             points: parseFloat(resObj.points || 0)
           };
         }).reverse().slice(0, 5);
      }
  
      // 4. Instant Championship Lookup
      const championships = WORLD_CHAMPIONS[code] || [];
  
      const payload = { career, season_results, championships };
      driverCache.set(code, payload);
      res.status(200).json(payload);
    } catch (error) {
      const cached = driverCache.get(code);
      if (cached) return res.status(200).json({ ...cached, _stale: true });
      return res.status(503).json({ error: 'Driver data temporarily unavailable' });
    }
  }
