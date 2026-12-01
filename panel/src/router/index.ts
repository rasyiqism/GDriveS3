import { createRouter, createWebHashHistory } from "vue-router";

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: "/login",
      name: "login",
      component: () => import("../views/LoginView.vue"),
    },
    {
      path: "/",
      component: () => import("../components/AppLayout.vue"),
      children: [
        {
          path: "",
          redirect: "/dashboard",
        },
        {
          path: "dashboard",
          name: "dashboard",
          component: () => import("../views/DashboardView.vue"),
        },
        {
          path: "buckets",
          name: "buckets",
          component: () => import("../views/BucketsView.vue"),
        },
        {
          path: "buckets/:id",
          name: "file-manager",
          component: () => import("../views/FileManagerView.vue"),
        },
        {
          path: "accounts",
          name: "accounts",
          component: () => import("../views/AccountsView.vue"),
        },
        {
          path: "layer2",
          name: "layer2",
          component: () => import("../views/Layer2View.vue"),
        },
        {
          path: "keys",
          name: "keys",
          component: () => import("../views/KeysView.vue"),
        },
        {
          path: "logs",
          name: "logs",
          component: () => import("../views/LogsView.vue"),
        },
        {
          path: "settings",
          name: "settings",
          component: () => import("../views/SettingsView.vue"),
        },
      ],
    },
  ],
});

router.beforeEach(async (to) => {
  if (to.path === "/login") return true;
  try {
    const res = await fetch("/api/me");
    if (res.status === 401) {
      return "/login";
    }
  } catch {
    // Allow navigation when offline/dev error is handled by view
  }
  return true;
});

export default router;
