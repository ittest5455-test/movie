// Cloudflare Pages Function: LINE Login OAuth 2.0 Handler (/api/line-auth)
// Requires Cloudflare Environment Variables:
//   LINE_CHANNEL_ID
//   LINE_CHANNEL_SECRET
// Optional:
//   GOOGLE_SCRIPT_URL (defaults to project Apps Script Web App URL)

const DEFAULT_GOOGLE_SCRIPT_URL =
  "https://script.google.com/macros/s/AKfycbyKnLnnu7iJ3uPSV3tdpLO5HL6pZMGy5qzHSLu8Y4RoQq5MIYj1QVFXgZ3miynuNjPX/exec";

function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function redirectWithHash(origin, key, payloadObj) {
  const encoded = toBase64Url(JSON.stringify(payloadObj));
  return Response.redirect(`${origin}/#${key}=${encoded}`, 302);
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const origin = url.origin;
  const callbackUrl = `${origin}/api/line-auth`;

  const channelId = (env && env.LINE_CHANNEL_ID) || "";
  const channelSecret = (env && env.LINE_CHANNEL_SECRET) || "";
  const gasUrl = (env && env.GOOGLE_SCRIPT_URL) || DEFAULT_GOOGLE_SCRIPT_URL;

  // Step 1: Start LINE Login OAuth redirect
  if (url.searchParams.get("mode") === "start") {
    if (!channelId || !channelSecret) {
      return redirectWithHash(origin, "social_auth", {
        success: false,
        provider: "line",
        message: "ยังไม่ได้ตั้งค่า LINE_CHANNEL_ID / LINE_CHANNEL_SECRET ใน Cloudflare Pages"
      });
    }

    const state = crypto.randomUUID().replace(/-/g, "");
    const authUrl = new URL("https://access.line.me/oauth2/v2.1/authorize");
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", channelId);
    authUrl.searchParams.set("redirect_uri", callbackUrl);
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("scope", "profile openid");

    return new Response(null, {
      status: 302,
      headers: {
        Location: authUrl.toString(),
        "Set-Cookie": `line_oauth_state=${state}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`
      }
    });
  }

  // Step 2: Handle LINE OAuth Callback
  const errorParam = url.searchParams.get("error");
  if (errorParam) {
    return redirectWithHash(origin, "social_auth", {
      success: false,
      provider: "line",
      message: "ยกเลิกการเข้าสู่ระบบด้วย LINE"
    });
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code) {
    return redirectWithHash(origin, "social_auth", {
      success: false,
      provider: "line",
      message: "ไม่พบรหัสยืนยันจาก LINE (missing code)"
    });
  }

  // Verify CSRF state cookie if present
  const cookieHeader = request.headers.get("Cookie") || "";
  const stateMatch = cookieHeader.match(/line_oauth_state=([a-zA-Z0-9]+)/);
  if (stateMatch && state && stateMatch[1] !== state) {
    return redirectWithHash(origin, "social_auth", {
      success: false,
      provider: "line",
      message: "การยืนยันความปลอดภัยไม่ตรงกัน กรุณาลองใหม่อีกครั้ง"
    });
  }

  if (!channelId || !channelSecret) {
    return redirectWithHash(origin, "social_auth", {
      success: false,
      provider: "line",
      message: "ยังไม่ได้ตั้งค่า LINE_CHANNEL_ID / LINE_CHANNEL_SECRET ใน Cloudflare Pages"
    });
  }

  try {
    // Exchange code for access token
    const tokenBody = new URLSearchParams({
      grant_type: "authorization_code",
      code: code,
      redirect_uri: callbackUrl,
      client_id: channelId,
      client_secret: channelSecret
    });

    const tokenRes = await fetch("https://api.line.me/oauth2/v2.1/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: tokenBody.toString()
    });

    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      return redirectWithHash(origin, "social_auth", {
        success: false,
        provider: "line",
        message: "ไม่สามารถยืนยันโทเค็นกับ LINE ได้ กรุณาตรวจสอบ Callback URL และ Channel Secret"
      });
    }

    // Fetch LINE user profile
    const profileRes = await fetch("https://api.line.me/v2/profile", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const profile = await profileRes.json();
    if (!profileRes.ok || !profile.userId) {
      return redirectWithHash(origin, "social_auth", {
        success: false,
        provider: "line",
        message: "ไม่สามารถดึงข้อมูลโปรไฟล์ LINE ได้"
      });
    }

    // Sync / Login with Google Apps Script (Google Sheet)
    const gasRes = await fetch(gasUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        action: "social_login",
        provider: "line",
        socialId: `line:${profile.userId}`,
        displayName: profile.displayName || "LINE User",
        picture: profile.pictureUrl || ""
      })
    });

    const gasText = await gasRes.text();
    let gasResult = {};
    try {
      gasResult = JSON.parse(gasText);
    } catch (e) {
      gasResult = { success: false, message: "ระบบฐานข้อมูลตอบกลับไม่ถูกต้อง กรุณาอัปเดต Code.gs เวอร์ชันล่าสุด" };
    }

    return redirectWithHash(origin, "social_auth", {
      ...gasResult,
      provider: "line",
      displayName: profile.displayName || "LINE User"
    });
  } catch (err) {
    return redirectWithHash(origin, "social_auth", {
      success: false,
      provider: "line",
      message: "เกิดข้อผิดพลาดในการเชื่อมต่อ LINE: " + err.message
    });
  }
}
