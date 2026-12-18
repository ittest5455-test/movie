export async function onRequest(context) {
  const url = new URL(context.request.url);
  let id = url.searchParams.get("id");
  const targetUrl = url.searchParams.get("url");

  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "*",
  };

  if (context.request.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  // Segment proxy for CDNs (e.g. cdn.getplayer.xyz) that block third-party Origins via CORS
  const segTarget = url.searchParams.get("seg");
  if (segTarget) {
    try {
      const segUrl = new URL(segTarget);
      const allowedHosts = ["cdn.getplayer.xyz", "getplay-cdn.com", "torbo007.com", "r2.torbo007.com", "dohd007.com", "test1.ok-720.com"];
      const isAllowed = allowedHosts.some(h => segUrl.hostname === h || segUrl.hostname.endsWith("." + h));
      if (!isAllowed || (segUrl.protocol !== "https:" && segUrl.protocol !== "http:")) {
        return new Response("Forbidden segment host", { status: 403, headers: corsHeaders });
      }
      const segReferer = (segUrl.hostname.includes("dohd007") || segUrl.hostname.includes("r2.torbo007"))
        ? "https://dohd007.com/"
        : (segUrl.hostname.includes("torbo007")
          ? "https://torbo007.com/"
          : (segUrl.hostname.includes("ok-720") ? "https://ok-hd.com/" : "https://getplay-cdn.com/"));
      const segOrigin = new URL(segReferer).origin;
      const reqHeaders = {
        "User-Agent": context.request.headers.get("User-Agent") || "Mozilla/5.0",
        "Referer": segReferer,
        "Origin": segOrigin
      };
      const rangeHeader = context.request.headers.get("Range");
      if (rangeHeader) reqHeaders["Range"] = rangeHeader;

      const segRes = await fetch(segUrl.toString(), { headers: reqHeaders });
      const resHeaders = new Headers(corsHeaders);
      const ct = segRes.headers.get("Content-Type");
      if (ct) resHeaders.set("Content-Type", ct);
      const cl = segRes.headers.get("Content-Length");
      if (cl) resHeaders.set("Content-Length", cl);
      const cr = segRes.headers.get("Content-Range");
      if (cr) resHeaders.set("Content-Range", cr);
      resHeaders.set("Cache-Control", segRes.headers.get("Cache-Control") || "public, max-age=432000");

      return new Response(segRes.body, {
        status: segRes.status,
        headers: resHeaders
      });
    } catch (err) {
      return new Response("Segment proxy error: " + err.message, { status: 502, headers: corsHeaders });
    }
  }

  // Extract ID if full URL passed
  if (!id && targetUrl) {
    const m = targetUrl.match(/\/embed\/([a-f0-9]{20,})/i) || targetUrl.match(/[?&]v=([a-f0-9]{20,})/i);
    if (m && m[1]) id = m[1];
  }

  if (!id) {
    return new Response("Missing id parameter", { status: 400, headers: corsHeaders });
  }

  const userAgent = context.request.headers.get("User-Agent") || "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15";
  
  // Support MYSERIESHD (ok-hd), WOW-DRAMA (getplay-cdn) and GOSERIES4K (torbo007 / dohd007)
  const src = (url.searchParams.get("src") || "").toLowerCase();
  const isOKHD = src === "ok-hd" || src === "okhd" || src === "myserieshd" || (targetUrl && targetUrl.includes("ok-hd.com"));
  const isDoHD = src === "dohd007" || (targetUrl && targetUrl.includes("dohd007"));
  const isGOSeries = src === "torbo007" || src === "goseries" || src === "goseries4k" || (targetUrl && targetUrl.includes("torbo007"));
  
  let API_BASE = "https://getplay-cdn.com";
  let parentHost = "wow-drama.com";
  let embedUrl = `https://getplay-cdn.com/embed/${id}`;
  let streamDomain = "https://getplay-cdn.com";
  let m3u8Path = "index.m3u8";

  if (isOKHD) {
    API_BASE = "https://ok-hd.com";
    parentHost = "myserieshd.com";
    embedUrl = `https://ok-hd.com/play/${id}`;
    streamDomain = "https://test1.ok-720.com";
    m3u8Path = "playerlist.m3u8";
  } else if (isDoHD) {
    API_BASE = "https://dohd007.com";
    parentHost = "goseries4k.com";
    embedUrl = `https://dohd007.com/embed/${id}`;
    streamDomain = "https://dohd007.com";
    m3u8Path = "index.m3u8";
  } else if (isGOSeries) {
    API_BASE = "https://torbo007.com";
    parentHost = "goseries4k.com";
    embedUrl = `https://torbo007.com/embed/${id}`;
    streamDomain = "https://torbo007.com";
    m3u8Path = "index.m3u8";
  }

  try {
    let masterM3u8Url = "";

    // 1. Request Playback Stream ID / Token from target CDN
    if ((!isOKHD && !isGOSeries) || isDoHD) {
      // getplay-cdn.com updated to /api/v2/stream/{id} (no longer uses /api/tokenplay)
      const v2Res = await fetch(
        `${API_BASE}/api/v2/stream/${encodeURIComponent(id)}?parent=${encodeURIComponent(parentHost)}&_=${Date.now()}`,
        {
          headers: {
            "User-Agent": userAgent,
            "Referer": embedUrl,
            "Origin": API_BASE
          }
        }
      );
      if (v2Res.ok) {
        const v2Data = await v2Res.json();
        if (v2Data && v2Data.stream_id) {
          masterM3u8Url = `${streamDomain}/api/stream/${v2Data.stream_id}/${m3u8Path}`;
        }
      }
    }

    if (!masterM3u8Url) {
      const tokenRes = await fetch(`${API_BASE}/api/tokenplay`, {
        method: "POST",
        headers: {
          "User-Agent": userAgent,
          "Content-Type": "application/json",
          "X-Requested-With": "XMLHttpRequest",
          "Referer": embedUrl,
          "Origin": API_BASE
        },
        body: JSON.stringify({ md5: id, parent: parentHost })
      });

      if (!tokenRes.ok) {
        return new Response(`Token request failed: ${tokenRes.status}`, { status: 502, headers: corsHeaders });
      }

      const tokenData = await tokenRes.json();
      if (!tokenData || tokenData.error || !tokenData.stream_id) {
        return new Response(JSON.stringify({ error: tokenData?.error || "Invalid token data" }), {
          status: 502,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }

      masterM3u8Url = `${streamDomain}/api/stream/${tokenData.stream_id}/${m3u8Path}?token=${encodeURIComponent(tokenData.token)}&expires=${tokenData.expires}&parent=${encodeURIComponent(parentHost)}&sid=${tokenData.session_id}`;
    }

    // 2. Fetch Master m3u8 playlist
    
    const masterRes = await fetch(masterM3u8Url, {
      headers: {
        "User-Agent": userAgent,
        "Referer": embedUrl,
        "Origin": API_BASE
      }
    });

    if (!masterRes.ok) {
      return new Response("Master playlist fetch failed", { status: masterRes.status, headers: corsHeaders });
    }

    const masterText = await masterRes.text();
    let finalPlaylist = masterText;

    // 3. If master playlist contains multiple streams, proxy all variants for ABR or resolve requested quality
    if (masterText.includes("#EXT-X-STREAM-INF:")) {
      const lines = masterText.trim().split("\n");
      const streams = [];
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].includes("#EXT-X-STREAM-INF:")) {
          const inf = lines[i].trim();
          const rawNext = (lines[i + 1] || "").trim();
          if (rawNext && !rawNext.startsWith("#")) {
            let resolvedUrl = rawNext;
            try {
              resolvedUrl = new URL(rawNext, masterM3u8Url).toString();
            } catch (e) {}
            streams.push({ inf, url: resolvedUrl });
          }
        }
      }

      const requestedQuality = url.searchParams.get("quality");
      if (requestedQuality === null && streams.length > 1) {
        const masterLines = ["#EXTM3U", "#EXT-X-VERSION:3"];
        for (let idx = 0; idx < streams.length; idx++) {
          masterLines.push(streams[idx].inf);
          const qParam = `${url.origin}${url.pathname}?id=${encodeURIComponent(id)}${src ? "&src=" + encodeURIComponent(src) : ""}&quality=${idx}`;
          masterLines.push(qParam);
        }
        finalPlaylist = masterLines.join("\n");
      } else if (streams.length > 0) {
        let chosenUrl = "";
        if (requestedQuality !== null) {
          if (/^\d+$/.test(requestedQuality) && streams[Number(requestedQuality)]) {
            chosenUrl = streams[Number(requestedQuality)].url;
          } else {
            const match = streams.find(s => s.inf.includes(requestedQuality) || s.url.includes(requestedQuality));
            if (match) chosenUrl = match.url;
          }
        }
        if (!chosenUrl) {
          chosenUrl = streams[0].url;
        }

        const variantRes = await fetch(chosenUrl, {
          headers: {
            "User-Agent": userAgent,
            "Referer": embedUrl,
            "Origin": API_BASE
          }
        });

        if (variantRes.ok) {
          finalPlaylist = await variantRes.text();
        }
      }
    }

    // 4. Proxy segment / key URLs on hosts that omit CORS headers for third-party Origins (e.g. cdn.getplayer.xyz)
    if (!finalPlaylist.includes("#EXT-X-STREAM-INF:")) {
      const proxyPrefix = `${url.origin}${url.pathname}?seg=`;
      finalPlaylist = finalPlaylist
        .split("\n")
        .map(line => {
          const trimmed = line.trim();
          if (!trimmed) return line;
          if (trimmed.startsWith("#EXT-X-KEY:") && (trimmed.includes("cdn.getplayer.xyz") || trimmed.includes("getplay-cdn.com") || trimmed.includes("dohd007.com"))) {
            return trimmed.replace(/URI="([^"]+)"/, (_, uri) => `URI="${proxyPrefix}${encodeURIComponent(uri)}"`);
          }
          if (!trimmed.startsWith("#") && (trimmed.includes("cdn.getplayer.xyz") || trimmed.includes("r2.torbo007.com"))) {
            let absUrl = trimmed;
            try {
              absUrl = new URL(trimmed, masterM3u8Url).toString();
            } catch (e) {}
            return `${proxyPrefix}${encodeURIComponent(absUrl)}`;
          }
          return line;
        })
        .join("\n");
    }

    const responseHeaders = new Headers(corsHeaders);
    responseHeaders.set("Content-Type", "application/vnd.apple.mpegurl");
    responseHeaders.set("Cache-Control", "no-cache, no-store, must-revalidate");

    return new Response(finalPlaylist, {
      status: 200,
      headers: responseHeaders
    });
  } catch (err) {
    return new Response("Internal Proxy Error: " + err.message, { status: 500, headers: corsHeaders });
  }
}
