/**
 * Database types for the Lead Gen Co-Pilot schema.
 *
 * GENERATED from the live project (ritesh-lead-gen / xztdlnoyqtfbghvypwnr) via
 * the Supabase type generator after applying migrations 0001-0003. Regenerate
 * after any schema change:
 *
 *   supabase gen types typescript --project-id xztdlnoyqtfbghvypwnr --schema public > src/types/db.ts
 *
 * `text` columns constrained by CHECK (not by a Postgres enum) are typed as
 * `string` here; the semantic string unions live in `src/types/domain.ts`.
 *
 * HAND-EDITED since generation: the three columns added by
 * `supabase/migrations/0004_pipeline.sql` (lead_sources.item_index,
 * runs.mapper_version, runs.items_skipped) are declared below so the ingestion
 * code typechecks before that migration is applied. Re-running the generator
 * after applying 0004 reproduces them and this note can go.
 */

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.15"
  }
  public: {
    Tables: {
      app_settings: {
        Row: {
          created_at: string
          default_test_size: number
          id: number
          monthly_budget_cap_usd: number
          per_run_cap_usd: number
          updated_at: string
          website_check_enabled: boolean
        }
        Insert: {
          created_at?: string
          default_test_size?: number
          id?: number
          monthly_budget_cap_usd?: number
          per_run_cap_usd?: number
          updated_at?: string
          website_check_enabled?: boolean
        }
        Update: {
          created_at?: string
          default_test_size?: number
          id?: number
          monthly_budget_cap_usd?: number
          per_run_cap_usd?: number
          updated_at?: string
          website_check_enabled?: boolean
        }
        Relationships: []
      }
      chats: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          title: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          title?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "chats_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      lead_sources: {
        Row: {
          created_at: string
          id: string
          item_index: number | null
          lead_id: string
          run_id: string | null
          source: string
          source_payload: Json
        }
        Insert: {
          created_at?: string
          id?: string
          item_index?: number | null
          lead_id: string
          run_id?: string | null
          source: string
          source_payload: Json
        }
        Update: {
          created_at?: string
          id?: string
          item_index?: number | null
          lead_id?: string
          run_id?: string | null
          source?: string
          source_payload?: Json
        }
        Relationships: [
          {
            foreignKeyName: "lead_sources_lead_id_fkey"
            columns: ["lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lead_sources_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "runs"
            referencedColumns: ["id"]
          },
        ]
      }
      leads: {
        Row: {
          company: string | null
          company_domain: string | null
          company_size: string | null
          created_at: string
          email: string | null
          email_norm: string | null
          email_status: string
          first_name: string | null
          full_name: string | null
          id: string
          industry: string | null
          kind: string
          last_name: string | null
          linkedin_slug: string | null
          linkedin_url: string | null
          location: string | null
          name_company_key: string | null
          phone: string | null
          run_id: string | null
          segment_id: string | null
          source: string
          source_payload: Json | null
          title: string | null
          updated_at: string
          verification_score: number | null
          verification_status: string
          verified_at: string | null
          website_live: boolean | null
        }
        Insert: {
          company?: string | null
          company_domain?: string | null
          company_size?: string | null
          created_at?: string
          email?: string | null
          email_norm?: string | null
          email_status?: string
          first_name?: string | null
          full_name?: string | null
          id?: string
          industry?: string | null
          kind?: string
          last_name?: string | null
          linkedin_slug?: string | null
          linkedin_url?: string | null
          location?: string | null
          name_company_key?: string | null
          phone?: string | null
          run_id?: string | null
          segment_id?: string | null
          source: string
          source_payload?: Json | null
          title?: string | null
          updated_at?: string
          verification_score?: number | null
          verification_status?: string
          verified_at?: string | null
          website_live?: boolean | null
        }
        Update: {
          company?: string | null
          company_domain?: string | null
          company_size?: string | null
          created_at?: string
          email?: string | null
          email_norm?: string | null
          email_status?: string
          first_name?: string | null
          full_name?: string | null
          id?: string
          industry?: string | null
          kind?: string
          last_name?: string | null
          linkedin_slug?: string | null
          linkedin_url?: string | null
          location?: string | null
          name_company_key?: string | null
          phone?: string | null
          run_id?: string | null
          segment_id?: string | null
          source?: string
          source_payload?: Json | null
          title?: string | null
          updated_at?: string
          verification_score?: number | null
          verification_status?: string
          verified_at?: string | null
          website_live?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "leads_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leads_segment_id_fkey"
            columns: ["segment_id"]
            isOneToOne: false
            referencedRelation: "segments"
            referencedColumns: ["id"]
          },
        ]
      }
      messages: {
        Row: {
          chat_id: string
          content: Json
          created_at: string
          id: string
          role: string
        }
        Insert: {
          chat_id: string
          content: Json
          created_at?: string
          id?: string
          role: string
        }
        Update: {
          chat_id?: string
          content?: Json
          created_at?: string
          id?: string
          role?: string
        }
        Relationships: [
          {
            foreignKeyName: "messages_chat_id_fkey"
            columns: ["chat_id"]
            isOneToOne: false
            referencedRelation: "chats"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          created_at: string
          full_name: string | null
          id: string
          role: string
        }
        Insert: {
          created_at?: string
          full_name?: string | null
          id: string
          role?: string
        }
        Update: {
          created_at?: string
          full_name?: string | null
          id?: string
          role?: string
        }
        Relationships: []
      }
      runs: {
        Row: {
          actor_id: string
          apify_dataset_id: string | null
          apify_run_id: string | null
          cost_actual: number | null
          cost_estimated: number | null
          created_at: string
          error: string | null
          finished_at: string | null
          id: string
          ingest_cursor: number
          ingested_at: string | null
          input: Json
          item_count: number
          items_skipped: number
          kind: string
          leads_merged: number
          leads_new: number
          mapper_version: number | null
          mode: string
          segment_id: string | null
          source: string
          started_at: string | null
          status: string
          updated_at: string
          webhook_received_at: string | null
        }
        Insert: {
          actor_id: string
          apify_dataset_id?: string | null
          apify_run_id?: string | null
          cost_actual?: number | null
          cost_estimated?: number | null
          created_at?: string
          error?: string | null
          finished_at?: string | null
          id?: string
          ingest_cursor?: number
          ingested_at?: string | null
          input: Json
          item_count?: number
          items_skipped?: number
          kind: string
          leads_merged?: number
          leads_new?: number
          mapper_version?: number | null
          mode: string
          segment_id?: string | null
          source: string
          started_at?: string | null
          status?: string
          updated_at?: string
          webhook_received_at?: string | null
        }
        Update: {
          actor_id?: string
          apify_dataset_id?: string | null
          apify_run_id?: string | null
          cost_actual?: number | null
          cost_estimated?: number | null
          created_at?: string
          error?: string | null
          finished_at?: string | null
          id?: string
          ingest_cursor?: number
          ingested_at?: string | null
          input?: Json
          item_count?: number
          items_skipped?: number
          kind?: string
          leads_merged?: number
          leads_new?: number
          mapper_version?: number | null
          mode?: string
          segment_id?: string | null
          source?: string
          started_at?: string | null
          status?: string
          updated_at?: string
          webhook_received_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "runs_segment_id_fkey"
            columns: ["segment_id"]
            isOneToOne: false
            referencedRelation: "segments"
            referencedColumns: ["id"]
          },
        ]
      }
      segments: {
        Row: {
          chat_id: string | null
          created_at: string
          full_approved_at: string | null
          full_approved_by: string | null
          icp: Json
          id: string
          match_rate: number | null
          name: string
          quality_report: Json | null
          source_plans: Json
          stage_estimates: Json | null
          status: string
          test_approved_at: string | null
          test_approved_by: string | null
          updated_at: string
        }
        Insert: {
          chat_id?: string | null
          created_at?: string
          full_approved_at?: string | null
          full_approved_by?: string | null
          icp?: Json
          id?: string
          match_rate?: number | null
          name: string
          quality_report?: Json | null
          source_plans?: Json
          stage_estimates?: Json | null
          status?: string
          test_approved_at?: string | null
          test_approved_by?: string | null
          updated_at?: string
        }
        Update: {
          chat_id?: string | null
          created_at?: string
          full_approved_at?: string | null
          full_approved_by?: string | null
          icp?: Json
          id?: string
          match_rate?: number | null
          name?: string
          quality_report?: Json | null
          source_plans?: Json
          stage_estimates?: Json | null
          status?: string
          test_approved_at?: string | null
          test_approved_by?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "segments_chat_id_fkey"
            columns: ["chat_id"]
            isOneToOne: false
            referencedRelation: "chats"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "segments_full_approved_by_fkey"
            columns: ["full_approved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "segments_test_approved_by_fkey"
            columns: ["test_approved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      verification_results: {
        Row: {
          checked_at: string
          created_at: string
          details: Json | null
          id: string
          kind: string
          lead_id: string
          run_id: string | null
          score: number | null
          status: string
        }
        Insert: {
          checked_at?: string
          created_at?: string
          details?: Json | null
          id?: string
          kind: string
          lead_id: string
          run_id?: string | null
          score?: number | null
          status: string
        }
        Update: {
          checked_at?: string
          created_at?: string
          details?: Json | null
          id?: string
          kind?: string
          lead_id?: string
          run_id?: string | null
          score?: number | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "verification_results_lead_id_fkey"
            columns: ["lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "verification_results_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "runs"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      dashboard_stats: {
        Row: {
          active_runs: number | null
          leads_7d: number | null
          mtd_spend: number | null
          total_leads: number | null
          verified_leads: number | null
          verified_pct: number | null
        }
        Relationships: []
      }
    }
    Functions: {
      [_ in never]: never
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
