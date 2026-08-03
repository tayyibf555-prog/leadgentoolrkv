/**
 * Database types for the Lead Gen Co-Pilot schema.
 *
 * Hand-authored in Phase 1 to mirror `supabase/migrations/0001_core.sql` and
 * `0002_views.sql` exactly, so the app is type-safe before the migrations have
 * been applied to the live project.
 *
 * Once the orchestrator has applied both migrations, regenerate this file to
 * remove any chance of drift:
 *
 *   supabase gen types typescript --project-id <ref> --schema public > src/types/db.ts
 *
 * Shape and conventions match the generator's output: `text` columns constrained
 * by CHECK (not by a Postgres enum) are typed as `string` here. The semantic
 * string unions for those columns live in `src/types/domain.ts`.
 */

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string
          created_at: string
          full_name: string | null
          role: string
        }
        Insert: {
          id: string
          created_at?: string
          full_name?: string | null
          role?: string
        }
        Update: {
          id?: string
          created_at?: string
          full_name?: string | null
          role?: string
        }
        Relationships: []
      }
      chats: {
        Row: {
          id: string
          created_at: string
          updated_at: string
          title: string
          created_by: string | null
        }
        Insert: {
          id?: string
          created_at?: string
          updated_at?: string
          title?: string
          created_by?: string | null
        }
        Update: {
          id?: string
          created_at?: string
          updated_at?: string
          title?: string
          created_by?: string | null
        }
        Relationships: []
      }
      messages: {
        Row: {
          id: string
          created_at: string
          chat_id: string
          role: string
          content: Json
        }
        Insert: {
          id?: string
          created_at?: string
          chat_id: string
          role: string
          content: Json
        }
        Update: {
          id?: string
          created_at?: string
          chat_id?: string
          role?: string
          content?: Json
        }
        Relationships: []
      }
      segments: {
        Row: {
          id: string
          created_at: string
          updated_at: string
          chat_id: string | null
          name: string
          icp: Json
          source_plans: Json
          status: string
          stage_estimates: Json | null
          match_rate: number | null
          quality_report: Json | null
          test_approved_at: string | null
          test_approved_by: string | null
          full_approved_at: string | null
          full_approved_by: string | null
        }
        Insert: {
          id?: string
          created_at?: string
          updated_at?: string
          chat_id?: string | null
          name: string
          icp?: Json
          source_plans?: Json
          status?: string
          stage_estimates?: Json | null
          match_rate?: number | null
          quality_report?: Json | null
          test_approved_at?: string | null
          test_approved_by?: string | null
          full_approved_at?: string | null
          full_approved_by?: string | null
        }
        Update: {
          id?: string
          created_at?: string
          updated_at?: string
          chat_id?: string | null
          name?: string
          icp?: Json
          source_plans?: Json
          status?: string
          stage_estimates?: Json | null
          match_rate?: number | null
          quality_report?: Json | null
          test_approved_at?: string | null
          test_approved_by?: string | null
          full_approved_at?: string | null
          full_approved_by?: string | null
        }
        Relationships: []
      }
      runs: {
        Row: {
          id: string
          created_at: string
          updated_at: string
          segment_id: string | null
          kind: string
          source: string
          actor_id: string
          mode: string
          apify_run_id: string | null
          apify_dataset_id: string | null
          input: Json
          status: string
          item_count: number
          leads_new: number
          leads_merged: number
          ingest_cursor: number
          cost_estimated: number | null
          cost_actual: number | null
          error: string | null
          started_at: string | null
          finished_at: string | null
          ingested_at: string | null
          webhook_received_at: string | null
        }
        Insert: {
          id?: string
          created_at?: string
          updated_at?: string
          segment_id?: string | null
          kind: string
          source: string
          actor_id: string
          mode: string
          apify_run_id?: string | null
          apify_dataset_id?: string | null
          input: Json
          status?: string
          item_count?: number
          leads_new?: number
          leads_merged?: number
          ingest_cursor?: number
          cost_estimated?: number | null
          cost_actual?: number | null
          error?: string | null
          started_at?: string | null
          finished_at?: string | null
          ingested_at?: string | null
          webhook_received_at?: string | null
        }
        Update: {
          id?: string
          created_at?: string
          updated_at?: string
          segment_id?: string | null
          kind?: string
          source?: string
          actor_id?: string
          mode?: string
          apify_run_id?: string | null
          apify_dataset_id?: string | null
          input?: Json
          status?: string
          item_count?: number
          leads_new?: number
          leads_merged?: number
          ingest_cursor?: number
          cost_estimated?: number | null
          cost_actual?: number | null
          error?: string | null
          started_at?: string | null
          finished_at?: string | null
          ingested_at?: string | null
          webhook_received_at?: string | null
        }
        Relationships: []
      }
      leads: {
        Row: {
          id: string
          created_at: string
          updated_at: string
          first_name: string | null
          last_name: string | null
          full_name: string | null
          title: string | null
          email: string | null
          phone: string | null
          company: string | null
          company_domain: string | null
          company_size: string | null
          industry: string | null
          linkedin_url: string | null
          location: string | null
          kind: string
          source: string
          source_payload: Json | null
          segment_id: string | null
          run_id: string | null
          email_norm: string | null
          linkedin_slug: string | null
          name_company_key: string | null
          verification_status: string
          verification_score: number | null
          email_status: string
          website_live: boolean | null
          verified_at: string | null
        }
        Insert: {
          id?: string
          created_at?: string
          updated_at?: string
          first_name?: string | null
          last_name?: string | null
          full_name?: string | null
          title?: string | null
          email?: string | null
          phone?: string | null
          company?: string | null
          company_domain?: string | null
          company_size?: string | null
          industry?: string | null
          linkedin_url?: string | null
          location?: string | null
          kind?: string
          source: string
          source_payload?: Json | null
          segment_id?: string | null
          run_id?: string | null
          email_norm?: string | null
          linkedin_slug?: string | null
          name_company_key?: string | null
          verification_status?: string
          verification_score?: number | null
          email_status?: string
          website_live?: boolean | null
          verified_at?: string | null
        }
        Update: {
          id?: string
          created_at?: string
          updated_at?: string
          first_name?: string | null
          last_name?: string | null
          full_name?: string | null
          title?: string | null
          email?: string | null
          phone?: string | null
          company?: string | null
          company_domain?: string | null
          company_size?: string | null
          industry?: string | null
          linkedin_url?: string | null
          location?: string | null
          kind?: string
          source?: string
          source_payload?: Json | null
          segment_id?: string | null
          run_id?: string | null
          email_norm?: string | null
          linkedin_slug?: string | null
          name_company_key?: string | null
          verification_status?: string
          verification_score?: number | null
          email_status?: string
          website_live?: boolean | null
          verified_at?: string | null
        }
        Relationships: []
      }
      lead_sources: {
        Row: {
          id: string
          created_at: string
          lead_id: string
          run_id: string | null
          source: string
          source_payload: Json
        }
        Insert: {
          id?: string
          created_at?: string
          lead_id: string
          run_id?: string | null
          source: string
          source_payload: Json
        }
        Update: {
          id?: string
          created_at?: string
          lead_id?: string
          run_id?: string | null
          source?: string
          source_payload?: Json
        }
        Relationships: []
      }
      verification_results: {
        Row: {
          id: string
          created_at: string
          lead_id: string
          run_id: string | null
          kind: string
          status: string
          score: number | null
          details: Json | null
          checked_at: string
        }
        Insert: {
          id?: string
          created_at?: string
          lead_id: string
          run_id?: string | null
          kind: string
          status: string
          score?: number | null
          details?: Json | null
          checked_at?: string
        }
        Update: {
          id?: string
          created_at?: string
          lead_id?: string
          run_id?: string | null
          kind?: string
          status?: string
          score?: number | null
          details?: Json | null
          checked_at?: string
        }
        Relationships: []
      }
      app_settings: {
        Row: {
          id: number
          created_at: string
          updated_at: string
          monthly_budget_cap_usd: number
          per_run_cap_usd: number
          website_check_enabled: boolean
          default_test_size: number
        }
        Insert: {
          id?: number
          created_at?: string
          updated_at?: string
          monthly_budget_cap_usd?: number
          per_run_cap_usd?: number
          website_check_enabled?: boolean
          default_test_size?: number
        }
        Update: {
          id?: number
          created_at?: string
          updated_at?: string
          monthly_budget_cap_usd?: number
          per_run_cap_usd?: number
          website_check_enabled?: boolean
          default_test_size?: number
        }
        Relationships: []
      }
    }
    Views: {
      /**
       * Aggregate columns are nullable here for the same reason the generator
       * marks them nullable: Postgres cannot prove non-nullability through a view.
       */
      dashboard_stats: {
        Row: {
          total_leads: number | null
          verified_leads: number | null
          verified_pct: number | null
          active_runs: number | null
          mtd_spend: number | null
          leads_7d: number | null
        }
        Relationships: []
      }
    }
    Functions: Record<never, never>
    Enums: Record<never, never>
    CompositeTypes: Record<never, never>
  }
}

type PublicSchema = Database['public']

export type Tables<T extends keyof (PublicSchema['Tables'] & PublicSchema['Views'])> =
  (PublicSchema['Tables'] & PublicSchema['Views'])[T] extends { Row: infer R } ? R : never

export type TablesInsert<T extends keyof PublicSchema['Tables']> =
  PublicSchema['Tables'][T] extends { Insert: infer I } ? I : never

export type TablesUpdate<T extends keyof PublicSchema['Tables']> =
  PublicSchema['Tables'][T] extends { Update: infer U } ? U : never
