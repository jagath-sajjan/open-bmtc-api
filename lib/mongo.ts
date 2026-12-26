import { MongoClient, type Db, type Document } from "mongodb";

export const DB_NAME = process.env.MONGO_DB_NAME || "bmtc";

function getMongoUri(): string {
  const uri = process.env.MONGO_DB;
  if (!uri) {
    throw new Error("MONGO_DB environment variable is not set");
  }
  return uri;
}

function getClientPromise(): Promise<MongoClient> {
  if (!globalThis._mongoClientPromise) {
    const client = new MongoClient(getMongoUri(), {
      maxPoolSize: 10,
      minPoolSize: 1,
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 8000,
    });
    globalThis._mongoClientPromise = client.connect().catch((err) => {
      globalThis._mongoClientPromise = undefined;
      throw err;
    });
  }
  return globalThis._mongoClientPromise;
}

export async function getDb(): Promise<Db> {
  const client = await getClientPromise();
  return client.db(DB_NAME);
}

export interface RouteDoc extends Document {
  id: string;
  chalo_route_id: string;
  name: string;
  name_lower: string;
  full_name: string;
  first_stop: string;
  last_stop: string;
  internal_name: string;
  direction: string;
  direction_id: 0 | 1;
  service_type: string;
  service_category: string;
  is_airport: boolean;
  is_premium: boolean;
  stop_count: number;
  stop_list: string[];
  stop_ids: string[];
  trip_count: number;
  geometry: {
    type: "LineString";
    coordinates: [number, number][];
  };
}

export interface StopDoc extends Document {
  id: string;
  chalo_stop_id: string;
  name: string;
  name_lower: string;
  name_kn: string | null;
  rms_stage_id: string | null;
  route_count: number;
  route_list: string[];
  variant_count: number;
  trip_count: number;
  geometry: {
    type: "Point";
    coordinates: [number, number];
  };
  location: {
    type: "Point";
    coordinates: [number, number];
  };
}

export interface AggregatedStopDoc extends Document {
  name: string;
  name_lower: string;
  name_kn: string | null;
  stop_ids: string[];
  route_count: number;
  route_list: string[];
  variant_count: number;
  trip_count: number;
  geometry: {
    type: "Point";
    coordinates: [number, number];
  };
}

export interface DatasetMetaDoc extends Document {
  _id: string;
  source: string;
  source_url: string;
  synced_at: string;
  sync_duration_ms: number;
  counts: {
    routes: number;
    stops: number;
    aggregated: number;
    route_numbers: number;
  };
}

export default getClientPromise;
