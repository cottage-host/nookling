import { render } from "preact";
import { App } from "./App";
import "./styles.css";

// One-time move of saved state from before the rename (inglenook… keys → nookling…), so a
// standalone visitor keeps their conversations.
try {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i);
    if (!k?.startsWith("inglenook")) continue;
    const nk = "nookling" + k.slice(9);
    if (localStorage.getItem(nk) === null) localStorage.setItem(nk, localStorage.getItem(k)!);
    localStorage.removeItem(k);
  }
} catch {}

render(<App />, document.getElementById("app")!);
