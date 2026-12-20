import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { startQuestion } from "./Ask";
import { setFallbackAsker } from "./voice";
import "./index.css";

// A spoken question on the main panel opens the ask screen, as a typed one does.
setFallbackAsker((q) => startQuestion(q, true));

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
