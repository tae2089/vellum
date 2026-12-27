use super::{Annotation, AnnotationCommand, AnnotationStore, limits};

impl AnnotationStore {
    /// A page merge changes the document baseline, not the editor undo stack.
    pub fn append_page_annotations(
        &mut self,
        mut added: Vec<Annotation>,
    ) -> Result<(), &'static str> {
        limits::prepare(&mut added)?;
        limits::check(self.annotations.iter().chain(&added))?;
        // Whole-store commands must not erase annotations on newly appended pages.
        for cmd in self.undo_stack.iter_mut().chain(&mut self.redo_stack) {
            if let AnnotationCommand::ReplaceAll { previous, next } = cmd {
                previous.extend_from_slice(&added);
                next.extend_from_slice(&added);
            }
        }
        self.annotations.append(&mut added);
        Ok(())
    }
}
