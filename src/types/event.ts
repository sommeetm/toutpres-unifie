export interface EventCategory {
  id: number;
  slug: string;
  name: string;
  icon: string | null;
  color: string | null;
  display_order: number | null;
}

export interface ToutPresEvent {
  id: string;
  slug: string;
  title: string;
  description: string;
  start_date: string;
  end_date: string;
  start_time: string | null;
  end_time: string | null;
  schedule_details: string | null;
  commune_insee: string | null;
  commune_name: string;
  venue_name: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  is_exact_location: boolean | null;
  is_free: boolean | null;
  price_details: string | null;
  price_info: string | null;
  price_min: number | null;
  is_family_friendly: boolean | null;
  location_environment: string | null;
  is_featured: boolean | null;
  image_url: string | null;
  image_copyright: string | null;
  official_url: string | null;
  organizer_name: string | null;
  organizer_contact: string | null;
  status: string;
  categories: EventCategory[];
}
