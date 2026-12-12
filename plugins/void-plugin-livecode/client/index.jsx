/**
 * Live code plugin client entry: the operator page (session, pending queue, approved list, blocks).
 * The audience page and the OBS overlay are static pages the plugin's server serves (pages/, assets/).
 */

export const routes = [
  { path: "", component: "LivecodePage", title: "Live Code" },
];

export const componentMap = {
  LivecodePage: () => import("./pages/LivecodePage"),
};
