export interface SharePreviewImage {
  url: string;
  type: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  alt: string;
}

// One shared link's preview page (share-preview.html.ts).
export interface SharePreview {
  title: string;
  description: string;
  image: SharePreviewImage;
  // og:url: the link as it was shared.
  url: string;
  // Where the person is sent on: the frontend page the link stands for.
  redirectTo: string;
  // Whether the link named a live event (false: the default preview). Read
  // by the failed-lookup rate limiter only; never shown.
  found: boolean;
}
