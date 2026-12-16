"! ABAP Unit tests of the record format (contract version 1). Run after installation and after every
"! support package. Add a test of collect( ) once it is implemented on the release.
CLASS ltc_records DEFINITION FINAL FOR TESTING RISK LEVEL HARMLESS DURATION SHORT.
  PRIVATE SECTION.
    METHODS item_is_one_json_line FOR TESTING.
    METHODS quotes_and_backslashes_escaped FOR TESTING.
ENDCLASS.


CLASS ltc_records IMPLEMENTATION.

  METHOD item_is_one_json_line.
    DATA(lv_record) = zcl_nova_spau_worklist=>item_record(
      VALUE #( object_type = `PROG` object_name = `RSXYZ` category = `note` ) ).
    cl_abap_unit_assert=>assert_equals(
      act = lv_record
      exp = `NOVA-SPAU|I|{"objectType":"PROG","objectName":"RSXYZ","category":"note","adjustmentStatus":"",`
         && `"note":"","transport":"","changedBy":"","changedOn":""}` ).
  ENDMETHOD.

  METHOD quotes_and_backslashes_escaped.
    DATA(lv_record) = zcl_nova_spau_worklist=>item_record(
      VALUE #( object_type = `CLAS` object_name = `A"B\C` ) ).
    cl_abap_unit_assert=>assert_char_cp( act = lv_record exp = `*"objectName":"A\"B\\C"*` ).
  ENDMETHOD.

ENDCLASS.
