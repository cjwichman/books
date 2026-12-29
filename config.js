// Project settings. Both Supabase values are public by design. Row-level security protects the data.
window.BOOKS_CONFIG = {
  supabaseUrl: 'https://sdbstvttikbudpldlxdx.supabase.co',
  supabaseKey: 'sb_publishable_BECdzFaaHbK8iaf_IOR4xA_AVOYiCmw',
  // Google sign-in returns to googleRedirect, which must be listed as a redirect URI in Google Cloud exactly as written.
  // With googleClientId empty, or at any other address, sign-in goes through Supabase instead. The client ID is public.
  googleClientId: '240961856409-jrl3tkem4n7ck4486e87thdljmek5297.apps.googleusercontent.com',
  googleRedirect: 'https://www.caseyjwichman.com/books/',
  // Formspree endpoint that emails feedback to the owner. The menu item is hidden while this is empty.
  feedbackUrl: 'https://formspree.io/f/mqpbndpe',
  // Google Books API key, used alongside Open Library. The key works only from www.caseyjwichman.com,
  // so it is safe to publish. Leave empty to search Open Library only.
  googleBooksKey: 'AIzaSyDawt4fD8NdM-twtiWyqRNS6oA2Snncl08',
  // Google Books requests allowed per device per day. After that, only Open Library is searched.
  googleDailyLimit: 200
};
