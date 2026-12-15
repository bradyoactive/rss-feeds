# Notes for Claude

## Subscribing to feeds in Miniflux

When asked to subscribe to a feed (Miniflux at `miniflux.brady.town`):

1. Subscribe with `POST /v1/feeds` (`feed_url`, `category_id`).
2. Confirm the first fetch worked (entries came in, `parsing_error_count` is 0).
3. **Always mark all the initial entries as read**:
   `PUT /v1/feeds/{feed_id}/mark-all-as-read`, then confirm the unread count is 0.
