import { Router } from "express";
import {
  getActivityContent,
  getCityContent,
  getCoordinateContent,
  getCountryContent,
  getDefaultMusicContent,
  getFiveElementAdvancedCardContent,
  getGoldListDefaultMemberContent,
  getMembershipContent,
  getNumberAdvancedCardContent,
  getNumberCurrentHoroscopeHistoryContent,
  getNumberHoroscopeImageContent,
  getNumberProfileMetricContent,
  getPlaylistContent,
  getPointPackContent,
  getReverseCoordinateContent,
  getStoreServiceContent,
  getUploadedMusicContent,
} from "../controllers/contentController.js";

const router = Router();

router.get("/activities", getActivityContent);
router.get("/store/memberships", getMembershipContent);
router.get("/store/point-packs", getPointPackContent);
router.get("/store/services", getStoreServiceContent);
router.get("/music/default", getDefaultMusicContent);
router.get("/music/playlists", getPlaylistContent);
router.get("/music/uploads", getUploadedMusicContent);
router.get("/gold-list/default-members", getGoldListDefaultMemberContent);
router.get("/cosmos/numbers/advanced-cards", getNumberAdvancedCardContent);
router.get("/cosmos/five-elements/advanced-cards", getFiveElementAdvancedCardContent);
router.get("/numbers/profile-metrics", getNumberProfileMetricContent);
router.get("/numbers/horoscope-images", getNumberHoroscopeImageContent);
router.get("/numbers/current-horoscope-history", getNumberCurrentHoroscopeHistoryContent);
router.get("/locations/countries", getCountryContent);
router.post("/locations/cities", getCityContent);
router.post("/locations/coordinates", getCoordinateContent);
router.post("/locations/reverse", getReverseCoordinateContent);

export default router;
