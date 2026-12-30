import { VIDEO_ID, videoId } from "./youtube";

/** The privacy-enhanced YouTube player: it sets no YouTube cookies until it is played. */
export default function Video({ id = VIDEO_ID }: { id?: string }) {
  const video = videoId(id);
  if (!video) return null;
  return (
    <section className="video" aria-labelledby="video-title">
      <h2 id="video-title">See it in action</h2>
      <div className="video-frame">
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${video}?rel=0`}
          title="Walkitecture on YouTube"
          loading="lazy"
          allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          referrerPolicy="strict-origin-when-cross-origin"
          allowFullScreen
        />
      </div>
    </section>
  );
}
