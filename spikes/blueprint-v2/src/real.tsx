// The same app with NO mock: what a real deployment looks like. Used only as the target of the recorder.
import { createRoot } from "react-dom/client";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(<App />);
