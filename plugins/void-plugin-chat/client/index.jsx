/**
 * Peer chat plugin client entry: exports the page for dynamic loading by the core client.
 */

export const routes = [
  { path: "", component: "PeerChatPage", title: "Peer Chat" },
];

export const componentMap = {
  PeerChatPage: () => import("./pages/PeerChatPage"),
};
