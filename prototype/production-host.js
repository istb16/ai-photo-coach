// Public app and guide pages use the custom domain on the released Firebase site.
const hostingOrigin = document.querySelector('meta[name="guide-analytics-origin"]').content;
if (hostingOrigin) {
  const alternateOrigin = hostingOrigin.replace(/\.web\.app$/, ".firebaseapp.com");
  if ([hostingOrigin, alternateOrigin].includes(location.origin)) {
    document.documentElement.hidden = true;
    location.replace(`https://aipc.tk3.biz${location.pathname}${location.search}${location.hash}`);
  }
}
