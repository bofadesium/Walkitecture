import { SpatialBoot } from "@webspatial/react-sdk";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { markSpatialRuntime } from "./spatial/webspatial";
import "./styles.css";

markSpatialRuntime();

/**
 * SpatialBoot loads the WebSpatial runtime on PICO OS 6 web apps (and other WebSpatial shells) before the app
 * mounts; in ordinary browsers it renders the app straight away. If the spatial runtime fails to start, the app
 * still opens as a flat page (SpatialBoot alone would leave it blank).
 */
function Root() {
  const [flat, setFlat] = useState(false);
  if (flat) return <App />;
  return (
    <SpatialBoot
      onError={(error) => {
        console.error("WebSpatial failed to start; showing the flat page", error);
        setFlat(true);
      }}
    >
      <App />
    </SpatialBoot>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
