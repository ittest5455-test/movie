// Cloudflare Pages Function: Google Sign-In Verification Handler (/api/google-auth)
// Requires Cloudflare Environment Variable:
//   GOOGLE_CLIENT_ID
// Optional:
//   GOOGLE_SCRIPT_URL (defaults to project Apps Script Web App URL)

const DEFAULT_GOOGLE_SCRIPT_URL =
  "https://script.google.com/macros/s/AKfycbyKnLnnu7iJ3uPSV3tdpLO5HL6pZMGy5qzHSLu8Y4RoQq5MIYj1QVFXgZ3miynuNjPX/exec";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Content-Type": "application/json; charset=utf-8"
};

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const clientId = (env && env.GOOGLE_CLIENT_ID) || "";
  const gasUrl = (env && env.GOOGLE_SCRIPT_URL) || DEFAULT_GOOGLE_SCRIPT_URL;

  // GET /api/google-auth -> return public Google Client ID for frontend GSI init
  if (request.method === "GET") {
    return new Response(
      JSON.stringify({
        configured: Boolean(clientId),
        clientId: clientId
      }),
      { status: 200, headers: corsHeaders }
    );
  }

  if (request.method !== "POST") {
    return new Response(JSON.stringify({ success: false, message: "Method not allowed" }), {
      status: 405,
      headers: corsHeaders
    });
  }

  if (!clientId) {
    return new Response(
      JSON.stringify({
        success: false,
        message: "ยังไม่ได้ตั้งค่า GOOGLE_CLIENT_ID ใน Cloudflare Pages"
      }),
      { status: 500, headers: corsHeaders }
    );
  }

  try {
    const body = await request.json();
    const credential = body && body.credential;
    const accessToken = body && body.accessToken;

    if (!credential && !accessToken) {
      return new Response(JSON.stringify({ success: false, message: "ไม่พบข้อมูลยืนยันจาก Google" }), {
        status: 400,
        headers: corsHeaders
      });
    }

    let email = "";
    let displayName = "";
    let picture = "";

    if (accessToken) {
      // Verify Google OAuth2 Access Token audience matches our GOOGLE_CLIENT_ID
      const verifyRes = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
      );
      const tokenInfo = await verifyRes.json();

      if (!verifyRes.ok || !tokenInfo || (tokenInfo.aud !== clientId && tokenInfo.azp !== clientId)) {
        return new Response(JSON.stringify({ success: false, message: "โทเค็น Google ไม่ถูกต้องหรือหมดอายุ" }), {
          status: 401,
          headers: corsHeaders
        });
      }

      // Fetch user profile (email, name, picture)
      const userInfoRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      const userInfo = await userInfoRes.json();

      if (!userInfoRes.ok || !userInfo || !userInfo.email) {
        return new Response(JSON.stringify({ success: false, message: "ไม่สามารถดึงข้อมูลอีเมลจาก Google ได้" }), {
          status: 401,
          headers: corsHeaders
        });
      }

      email = String(userInfo.email).trim().toLowerCase();
      displayName = userInfo.name || email.split("@")[0];
      picture = userInfo.picture || "";
    } else {
      // Verify Google ID Token via Google's tokeninfo endpoint
      const verifyRes = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`
      );
      const tokenInfo = await verifyRes.json();

      if (!verifyRes.ok || !tokenInfo || !tokenInfo.email) {
        return new Response(JSON.stringify({ success: false, message: "โทเค็น Google ไม่ถูกต้องหรือหมดอายุ" }), {
          status: 401,
          headers: corsHeaders
        });
      }

      if (tokenInfo.aud !== clientId) {
        return new Response(JSON.stringify({ success: false, message: "Google Client ID ไม่ตรงกัน" }), {
          status: 401,
          headers: corsHeaders
        });
      }

      email = String(tokenInfo.email).trim().toLowerCase();
      displayName = tokenInfo.name || email.split("@")[0];
      picture = tokenInfo.picture || "";
    }

    // Sync / Login with Google Apps Script (Google Sheet)
    const gasRes = await fetch(gasUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        action: "social_login",
        provider: "google",
        socialId: `google:${email}`,
        displayName: displayName,
        email: email,
        picture: picture,
        watchlist: body.watchlist || "[]",
        history: body.history || "[]"
      })
    });

    const gasText = await gasRes.text();
    let gasResult = {};
    try {
      gasResult = JSON.parse(gasText);
    } catch (e) {
      gasResult = { success: false, message: "ระบบฐานข้อมูลตอบกลับไม่ถูกต้อง กรุณาอัปเดต Code.gs เวอร์ชันล่าสุด" };
    }

    return new Response(
      JSON.stringify({
        ...gasResult,
        provider: "google",
        displayName: displayName
      }),
      { status: 200, headers: corsHeaders }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        success: false,
        message: "เกิดข้อผิดพลาดในการยืนยัน Google: " + err.message
      }),
      { status: 500, headers: corsHeaders }
    );
  }
}
