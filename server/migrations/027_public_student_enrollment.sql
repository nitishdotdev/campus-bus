-- Additive: the existing backend can continue using invitations without either column.
-- Do not change tenant views or expose a new writable setting through a scoped view.
ALTER TABLE colleges ADD COLUMN public_student_enrollment BOOLEAN NOT NULL DEFAULT false;
-- Historical accounts remain unclassified. This records the path, not proof of affiliation.
ALTER TABLE users ADD COLUMN student_enrollment_method TEXT
  CHECK (student_enrollment_method IS NULL OR
    (role = 'student' AND student_enrollment_method IN ('self_declared', 'invitation')));
CREATE INDEX colleges_public_student_directory ON colleges (slug)
  WHERE status = 'active' AND public_student_enrollment;
