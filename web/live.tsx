import React from "react";
import {createRoot} from "react-dom/client";
import "./theme.css";
import "./shell.css";
import Voyage from "./Voyage.tsx";

createRoot(document.getElementById("root")!).render(
  <main style={{maxWidth:1320,margin:"auto",padding:"clamp(12px,3vw,40px)",fontSize:16}}>
    <Voyage en={false} admin={false} projection />
  </main>
);
