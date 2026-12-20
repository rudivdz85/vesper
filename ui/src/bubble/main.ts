import "./bubble.css";
import { createBubble } from "./bubble";

declare global {
  interface Window {
    // The Mac app calls it with each state change and voice level.
    vesperBubble?: (event: unknown) => void;
  }
}

const bubble = createBubble(document.querySelector("button")!, (m) => window.webkit?.messageHandlers?.bubble?.postMessage(m));
window.vesperBubble = (e) => bubble.receive(e);
