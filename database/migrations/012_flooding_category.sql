ALTER TABLE events DROP CONSTRAINT events_category_check;
ALTER TABLE events ADD CONSTRAINT events_category_check CHECK (category IN (
  'public_services', 'traffic', 'security', 'weather', 'infrastructure', 'health', 'other', 'flooding'
));
