/** Media: the picture library shared by every survey (and by agents through upload_image). */
import { MediaLibrary } from "../components/media/MediaLibrary";

export function MediaPage() {
  return (
    <div>
      <div className="page-head">
        <h1>Media</h1>
        <span className="muted">Logos, backgrounds, welcome and end pages, question and answer pictures</span>
      </div>
      <p className="muted small">Pictures are kept in the database, so backups and database copies include them. Agents add pictures here with upload_image.</p>
      <MediaLibrary />
    </div>
  );
}
