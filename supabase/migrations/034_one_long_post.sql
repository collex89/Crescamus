-- Posts stay capped at 2,000 characters. One article-length post, published
-- by an admin on its author's behalf, is exempt by id. The feed folds any
-- post over the cap behind "Read more" (see renderPostCard in App.jsx).
alter table public.posts drop constraint if exists posts_text_check;
alter table public.posts add constraint posts_text_check
  check (char_length(text) <= 2000 or id = '758dcd18-55f2-4a41-903c-b11a2750bda9');
