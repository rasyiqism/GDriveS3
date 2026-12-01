import { defineConfig } from "vitepress";

export default defineConfig({
  title: "GDriveS3",
  description: "S3-Compatible Object Storage over Google Drive & External S3 Layer 2",
  base: "/",
  cleanUrls: true,
  sitemap: {
    hostname: "https://gdrives3.crediblemark.com",
  },
  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: "/logo.svg" }],
  ],
  themeConfig: {
    logo: "/logo.svg",
    nav: [
      { text: "Guide", link: "/guide/introduction" },
      { text: "Features", link: "/features/layer2-s3" },
      { text: "Reference", link: "/reference/s3-api" },
      { text: "Deployment", link: "/deployment/docker-dokploy" },
    ],
    sidebar: [
      {
        text: "Getting Started",
        collapsed: false,
        items: [
          { text: "Introduction", link: "/guide/introduction" },
          { text: "Quick Start", link: "/guide/quick-start" },
          { text: "Google OAuth 2.0 Setup", link: "/guide/google-oauth" },
        ],
      },
      {
        text: "Core Features",
        collapsed: false,
        items: [
          { text: "Google Drive Pool", link: "/features/drive-pool" },
          { text: "External S3 Layer 2 Pool", link: "/features/layer2-s3" },
          { text: "Buckets & File Manager", link: "/features/file-manager" },
          { text: "S3 Access Keys & Policies", link: "/features/access-keys" },
        ],
      },
      {
        text: "S3 Clients & API",
        collapsed: false,
        items: [
          { text: "Client Integrations", link: "/clients/integrations" },
          { text: "S3 API Compatibility", link: "/reference/s3-api" },
          { text: "Panel REST API", link: "/reference/rest-api" },
        ],
      },
      {
        text: "Deployment & Operations",
        collapsed: false,
        items: [
          { text: "Environment Variables", link: "/deployment/environment" },
          { text: "Docker, Dokploy & HTTPS", link: "/deployment/docker-dokploy" },
          { text: "Security Model", link: "/operations/security" },
          { text: "Maintenance & Backups", link: "/operations/maintenance" },
        ],
      },
      {
        text: "Deep Dive",
        collapsed: true,
        items: [
          { text: "Full User Guide", link: "/USER_GUIDE" },
          { text: "Technical Architecture", link: "/ARCHITECTURE" },
        ],
      },
    ],
    socialLinks: [
      { icon: "github", link: "https://github.com/crediblemark-official/GDriveS3" },
    ],
    search: {
      provider: "local",
    },
    outline: {
      level: [2, 3],
      label: "On this page",
    },
    docFooter: {
      prev: "Previous",
      next: "Next",
    },
    footer: {
      message: "Released under the MIT License.",
      copyright: "GDriveS3 — S3-Compatible Object Storage over Google Drive",
    },
  },
});
