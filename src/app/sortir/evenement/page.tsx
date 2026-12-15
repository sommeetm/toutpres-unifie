import { supabase } from "@/lib/supabase";
import EventDescription from "@/components/EventDescription";

export interface EventDetailItem {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  start_date: string;
  end_date: string | null;
  start_time: string | null;
  end_time: string | null;
  commune_name: string;
  venue_name: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  is_free: boolean | null;
  price_info?: string | null;
  price_details?: string | null;
  price_min?: number | null;
  schedule_details?: string | null;
  image_url: string | null;
  official_url: string | null;
  source_url?: string | null;
  event_categories?: Array<{
    categories:
      | {
          id?: string | number;
          slug?: string;
          name?: string;
        }
      | Array<{
          id?: string | number;
          slug?: string;
          name?: string;
        }>
      | null;
  }>;
}
