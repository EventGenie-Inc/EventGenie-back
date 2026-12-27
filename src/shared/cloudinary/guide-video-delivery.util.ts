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
// ─────────────────────────────────────────

const SIZE = 'c_limit,h_1280,w_1280';
const H264 = `${SIZE}/f_mp4,vc_h264/q_auto`;
const POSTER = `${SIZE}/so_auto/q_auto`;

export const GUIDE_VIDEO_EAGER = [
  `${SIZE}/f_webm,vc_vp9/q_auto/mp4`,
  `${SIZE}/f_mp4,vc_h265/q_auto/mp4`,
  `${H264}/mp4`,
  `${POSTER}/jpg`,
].join('|');

export interface GuideVideoUrls {
  posterUrl: string;
  playbackUrl: string;
  fallbackUrl: string;
}

export const guideVideoUrls = (cloudName: string, publicId: string): GuideVideoUrls => {
  const base = `https://res.cloudinary.com/${cloudName}/video/upload`;
  return {
    posterUrl: `${base}/${POSTER}/${publicId}.jpg`,
    playbackUrl: `${base}/${SIZE}/f_auto/q_auto/${publicId}.mp4`,
    fallbackUrl: `${base}/${H264}/${publicId}.mp4`,
  };
};
