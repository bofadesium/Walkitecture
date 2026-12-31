import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import SiteHeader from "../../brand/SiteHeader";
import { usePageTitle } from "../../pageTitle";
import CareerBlock from "../career/CareerBlock";
import PaySchedule from "../career/PaySchedule";
import { type Mode, PAGES } from "../pages";
import Modes from "./Modes";

/** `/play`: the hall between the three modes. Whoever leaves one of them comes out of its door (`state.from`). */
export default function ModesPage() {
  usePageTitle("Play");
  const { state } = useLocation() as { state: { from?: string } | null };
  const from = state?.from && state.from in PAGES ? (state.from as Mode) : undefined;
  // The 3D view that all three share is large: it loads while they look around.
  useEffect(() => void PAGES.story().catch(() => null), []);
  return (
    <div className="site">
      <SiteHeader />
      <main className="modes-page">
        <header className="modes-top">
          <div>
            <h1>Pick a door</h1>
            <p className="lede">Each room is a different way to explore a floor plan. You don't need an account.</p>
          </div>
          <CareerBlock />
        </header>
        <Modes from={from} />
        <PaySchedule />
      </main>
    </div>
  );
}
