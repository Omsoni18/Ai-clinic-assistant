-- What kind of clinic this is (dental, general physician, skin, ...). Clinics that signed up
-- before this column existed were all dental clinics, so they keep that; new ones choose.
ALTER TABLE "clinics" ADD COLUMN "specialty" TEXT NOT NULL DEFAULT 'dental';
ALTER TABLE "clinics" ALTER COLUMN "specialty" SET DEFAULT 'general';
