// A phone: a screen under 640 px wide whose main pointer is a finger. Width alone made any narrow
// desktop window the phone view (the maintainer, 2026-11-18: "we don't ever want a browser on a
// desktop to do that"); a desktop's main pointer is a mouse or trackpad, also on a laptop with a
// touch screen. The same query as main.css's phone layout.
export const PHONE_MEDIA_QUERY = '(max-width: 640px) and (pointer: coarse)';
