import { useState } from 'react';
import PatientPicker from './PatientPicker';
import AddAppointmentForm from './AddAppointmentForm';

export default function BookAppointmentFlow({ onClose, onSuccess, prefill, defaultDuration, existingPatient, onBackToPicker, initialPatient, startAtForm }) {
  const [pickedPatient, setPickedPatient] = useState(initialPatient || null);
  const [showPicker, setShowPicker] = useState(!(initialPatient || startAtForm));

  const activePatient = existingPatient || pickedPatient;

  return showPicker ? (
    <PatientPicker
      onClose={onClose}
      onSelect={({ patient }) => {
        setPickedPatient(patient);
        setShowPicker(false);
      }}
    />
  ) : (
    <AddAppointmentForm
      onClose={onClose}
      onSuccess={onSuccess}
      prefill={prefill}
      defaultDuration={defaultDuration}
      existingPatient={activePatient || undefined}
      onBackToPicker={onBackToPicker || (() => setShowPicker(true))}
    />
  );
}
