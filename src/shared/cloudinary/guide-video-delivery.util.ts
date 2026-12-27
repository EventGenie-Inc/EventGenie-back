// ─────────────────────────────────────────
//  GUIDE VIDEOS: how they are played (Ticket 19)
//
//  Cloudinary makes a video's versions on the first request for each, but
//  refuses to for a large original (the limit depends on the plan, well
//  under the 100 MB a guide video may be). So every version and the poster
//  are made in the background when the video is uploaded: GUIDE_VIDEO_EAGER,
//  signed into the upload. An address below must name exactly what was made,
//  part for part, or Cloudinary makes it again: change the two together.
//
//   - playbackUrl: f_auto picks the codec the browser plays best, one of the
//     three made (VP9, HEVC, H.264), q_auto the quality;
//   - fallbackUrl: the H.264 MP4 itself, which every browser plays;
//   - posterUrl: a frame Cloudinary chooses, as a JPG.
//  None is larger than 1280 on its longer side.
//
//  The website shows posters small, so it gets them by width instead
//  (guidePosterUrls; Round 4a): f_auto serves AVIF, WebP or JPG. The stored
//  versions f_auto looks for are exactly those in POSTER_FORMATS (checked
//  against Cloudinary, 27 Dec 2026: plain f_avif or f_jpg is not reused, and
//  f_auto itself makes the JPG).
// ─────────────────────────────────────────

const SIZE = 'c_limit,h_1280,w_1280';
const H264 = `${SIZE}/f_mp4,vc_h264/q_auto`;
const POSTER = `${SIZE}/so_auto/q_auto`;

const POSTER_WIDTHS = [320, 640, 960] as const;
const POSTER_WIDTH = 640;
const POSTER_FORMATS = ['f_avif,fl_aavif', 'f_webp', 'f_auto'] as const;
const sizedPoster = (width: number, format: (typeof POSTER_FORMATS)[number]): string => `c_limit,w_${width}/so_auto/${format}/q_auto`;

export const GUIDE_VIDEO_EAGER = [
  `${SIZE}/f_webm,vc_vp9/q_auto/mp4`,
  `${SIZE}/f_mp4,vc_h265/q_auto/mp4`,
  `${H264}/mp4`,
  `${POSTER}/jpg`,
  ...POSTER_WIDTHS.flatMap((width) => POSTER_FORMATS.map((format) => `${sizedPoster(width, format)}/jpg`)),
].join('|');

export interface GuideVideoUrls {
  posterUrl: string;
  playbackUrl: string;
  fallbackUrl: string;
}

export interface GuidePosterUrls {
  posterUrl: string;
  posterSrcSet: string;
}

// `videoWidth`: the original's, or null when unknown. A poster is never
// wider than its video, so srcset names the width it really has, once.
export const guidePosterUrls = (cloudName: string, publicId: string, videoWidth: number | null): GuidePosterUrls => {
  const urlAt = (width: number) => `https://res.cloudinary.com/${cloudName}/video/upload/${sizedPoster(width, 'f_auto')}/${publicId}.jpg`;
  const byRealWidth = new Map<number, string>();
  for (const width of POSTER_WIDTHS) {
    const real = Math.min(width, videoWidth ?? width);
    if (!byRealWidth.has(real)) byRealWidth.set(real, urlAt(width));
  }
  return {
    posterUrl: urlAt(POSTER_WIDTH),
    posterSrcSet: [...byRealWidth].map(([width, url]) => `${url} ${width}w`).join(', '),
  };
};

export const guideVideoUrls = (cloudName: string, publicId: string): GuideVideoUrls => {
  const base = `https://res.cloudinary.com/${cloudName}/video/upload`;
  return {
    posterUrl: `${base}/${POSTER}/${publicId}.jpg`,
    playbackUrl: `${base}/${SIZE}/f_auto/q_auto/${publicId}.mp4`,
    fallbackUrl: `${base}/${H264}/${publicId}.mp4`,
  };
};
