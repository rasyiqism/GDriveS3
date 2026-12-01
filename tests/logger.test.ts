import { describe, it, expect } from "bun:test";
import { logger, createHttpLogger } from "../server/core/logger";
import { Elysia } from "elysia";

describe("Terminal Logger Telemetry", () => {
  it("should render startup banner without errors", () => {
    expect(() => {
      logger.printBanner({
        version: "v1.0.0",
        s3Port: 9000,
        panelPort: 8787,
        host: "0.0.0.0",
        dataDir: "./gdrives3-data",
        oauthConfigured: true,
        accountsCount: 1,
        primaryEmail: "info.rasyiqi@gmail.com",
        balancingStrategy: "Round Robin",
      });
    }).not.toThrow();
  });

  it("should display custom domains cleanly in startup banner without border overflow", () => {
    const lines: string[] = [];
    const originalLog = console.log;
    console.log = (...args: any[]) => {
      lines.push(args.join(" ").replace(/\x1b\[[0-9;]*m/g, ""));
    };

    try {
      logger.printBanner({
        version: "v1.0.0",
        s3Port: 9000,
        panelPort: 8787,
        host: "0.0.0.0",
        dataDir: "/var/lib/gdrives3-data",
        oauthConfigured: true,
        s3PublicUrl: "https://s3.very-long-custom-domain.example.com",
        panelPublicUrl: "https://drive.very-long-custom-domain.example.com",
      });
    } finally {
      console.log = originalLog;
    }

    const output = lines.join("\n");
    expect(output).toContain("https://s3.very-long-custom-domain.example.com (:9000)");
    expect(output).toContain("https://drive.very-long-custom-domain.example.com (:8787)");
    const boxLines = lines.filter((l) => l.includes("│"));
    const lengths = new Set(boxLines.map((l) => l.length));
    expect(lengths.size).toBe(1);
  });

  it("should log request telemetry cleanly through Elysia middleware", async () => {
    let logged = false;
    const originalLog = console.log;
    console.log = (...args: any[]) => {
      const line = args.join(" ");
      if (line.includes("[s3]") && line.includes("/test-object")) {
        logged = true;
      }
      originalLog(...args);
    };

    try {
      const app = new Elysia()
        .use(createHttpLogger("s3"))
        .get("/test-object", () => "hello");

      const res = await app.handle(new Request("http://localhost/test-object"));
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("hello");
      await new Promise((r) => setTimeout(r, 50));
      expect(logged).toBe(true);
    } finally {
      console.log = originalLog;
    }
  });

  it("should skip static asset logging to prevent terminal flooding", async () => {
    let loggedStatic = false;
    const originalLog = console.log;
    console.log = (...args: any[]) => {
      const line = args.join(" ");
      if (line.includes("/assets/index.js")) {
        loggedStatic = true;
      }
      originalLog(...args);
    };

    try {
      const app = new Elysia()
        .use(createHttpLogger("panel"))
        .get("/assets/index.js", () => "console.log('chunk');");

      await app.handle(new Request("http://localhost/assets/index.js"));
      expect(loggedStatic).toBe(false);
    } finally {
      console.log = originalLog;
    }
  });
});
