export interface LocationCountryRecord {
  name: string;
  cn: string;
  code: string;
}

export interface LocationCityRecord {
  name: string;
  geo: string;
}

export interface LocationCoordinateRecord {
  lat: number;
  lng: number;
  countryCode: string;
  city: string;
}
