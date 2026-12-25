import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { GroupPage } from "./components/GroupPage";
import "./styles.css";

/** /g/<code> is a group-order link a friend opened; everything else is the app. */
const groupCode = /^\/g\/([A-Za-z0-9_-]{8,16})\/?$/.exec(window.location.pathname)?.[1];

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <div className="aurora" aria-hidden>
      <span />
      <span />
      <span />
    </div>
    {groupCode ? <GroupPage code={groupCode} /> : <App />}
  </StrictMode>,
);
