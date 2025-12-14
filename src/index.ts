// src/index.ts

export interface Env {
  AML_BUCKET: R2Bucket;
}

/**
 * 🔐 내부 업데이트용 임시 관리자 키
 * (나중에 env 변수로 분리 가능)
 */
const ADMIN_KEY = "aml-admin-key-2025";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // ----------------------------------------------------
    // 0) ROOT — API 정보 (배포/심사용)
    // ----------------------------------------------------
    if (path === "/") {
      return json({
        service: "AML Monitor API",
        status: "running",
        endpoints: [
          "/health",
          "/kofiu/vasp/latest",
          "/kofiu/restricted/latest",
          "/ofac/sdn/latest",
          "/un/sdn/latest",
        ],
      });
    }

    // ----------------------------------------------------
    // 1) HEALTH CHECK
    // ----------------------------------------------------
    if (path === "/health") {
      return json({
        status: "ok",
        worker: "aml-monitor-api",
        time: new Date().toISOString(),
      });
    }

    // ----------------------------------------------------
    // 2) KOFIU VASP — Latest Snapshot from R2
    // ----------------------------------------------------
    if (path === "/kofiu/vasp/latest") {
      const obj = await env.AML_BUCKET.get("kofiu/vasp/latest.json");
      if (!obj) return notFound("KOFIU VASP latest.json not found in R2");

      return json(await obj.json());
    }

    // ----------------------------------------------------
    // 2-1) KOFIU Restricted — Latest Snapshot from R2
    // ----------------------------------------------------
    if (path === "/kofiu/restricted/latest") {
      const obj = await env.AML_BUCKET.get("kofiu/restricted/latest.json");
      if (!obj) {
        return notFound("KOFIU restricted latest.json not found in R2");
      }

      return json(await obj.json());
    }

    // ----------------------------------------------------
    // 2-2) KOFIU Restricted — Update Snapshot (POST)
    // 🔐 x-admin-key 헤더 필요
    // ----------------------------------------------------
    if (
      path === "/internal/kofiu/restricted/update" &&
      request.method === "POST"
    ) {
      const auth = request.headers.get("x-admin-key");
      if (auth !== ADMIN_KEY) {
        return json({ error: "unauthorized" }, 401);
      }

      let body: any;
      try {
        body = await request.json();
      } catch {
        return json(
          { error: "invalid_json", message: "Request body must be JSON" },
          400
        );
      }

      if (!body || !Array.isArray(body.data)) {
        return json(
          {
            error: "invalid_payload",
            message: "`data` must be an array",
          },
          400
        );
      }

      const payload = {
        source: body.source || "kofiu_pdf",
        updatedAt: body.updatedAt || new Date().toISOString(),
        total: body.total ?? body.data.length,
        data: body.data,
      };

      await env.AML_BUCKET.put(
        "kofiu/restricted/latest.json",
        JSON.stringify(payload),
        {
          httpMetadata: { contentType: "application/json" },
        }
      );

      return json({
        status: "ok",
        key: "kofiu/restricted/latest.json",
        total: payload.total,
      });
    }

    // ----------------------------------------------------
    // 3) OFAC — Latest Snapshot from R2
    // ----------------------------------------------------
    if (path === "/ofac/sdn/latest") {
      const obj = await env.AML_BUCKET.get("ofac/latest.json");
      if (!obj) return notFound("OFAC latest.json not found in R2");

      return json(await obj.json());
    }

    // ----------------------------------------------------
    // 4) OFAC — Diff (latest vs prev)
    // ----------------------------------------------------
    if (path === "/ofac/sdn/diff") {
      const latestObj = await env.AML_BUCKET.get("ofac/latest.json");
      const prevObj = await env.AML_BUCKET.get("ofac/prev.json");

      if (!latestObj || !prevObj) {
        return json({
          error: "snapshot_missing",
          message: "Either latest.json or prev.json missing in R2",
        });
      }

      const latest = await latestObj.json<any>();
      const prev = await prevObj.json<any>();

      return json(computeOfacDiff(latest, prev));
    }

    // ----------------------------------------------------
    // 5) UN — Latest Snapshot from R2
    // ----------------------------------------------------
    if (path === "/un/sdn/latest") {
      const obj = await env.AML_BUCKET.get("un/latest.json");
      if (!obj) return notFound("UN latest.json not found in R2");

      return json(await obj.json());
    }

    // ----------------------------------------------------
    // 6) UN — History List
    // ----------------------------------------------------
    if (path === "/un/history") {
      const list = await env.AML_BUCKET.list({ prefix: "un/history/" });

      const items = list.objects.map((o) => ({
        key: o.key,
        uploaded: o.uploaded,
      }));

      return json(items);
    }

    return notFound("Unknown route: " + path);
  },
} satisfies ExportedHandler<Env>;

/* ======================================================
   Helper Functions
====================================================== */

function json(data: any, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

function notFound(msg: string): Response {
  return json({ error: "not_found", message: msg }, 404);
}

/* ======================================================
   OFAC Diff Logic
====================================================== */
function computeOfacDiff(latest: any, prev: any) {
  const latestMap = new Map(latest.data.map((p: any) => [p.uid, p]));
  const prevMap = new Map(prev.data.map((p: any) => [p.uid, p]));

  const added: any[] = [];
  const removed: any[] = [];

  for (const [uid, person] of latestMap) {
    if (!prevMap.has(uid)) added.push(person);
  }

  for (const [uid, person] of prevMap) {
    if (!latestMap.has(uid)) removed.push(person);
  }

  return {
    updatedAt: new Date().toISOString(),
    currentTotal: latest.total,
    previousTotal: prev.total,
    addedCount: added.length,
    removedCount: removed.length,
    added,
    removed,
  };
}
